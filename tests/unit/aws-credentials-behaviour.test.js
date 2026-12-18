import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  clearAwsCredentialCache,
  detectCredentialMode,
  resolveAwsCredentials,
  resolveRegion,
} from "../../open-sse/shared/awsCredentials.js";
import { AWS_CREDENTIAL_MODE } from "../../open-sse/config/awsConstants.js";

const STATIC_CONNECTION = {
  apiKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
  providerSpecificData: {
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    region: "eu-west-1",
  },
};

const PROFILE_CONNECTION = {
  providerSpecificData: { profile: "my-sso-profile", region: "us-west-2" },
};

function fakeSdk(fromIniImpl) {
  return { fromIni: vi.fn(() => fromIniImpl) };
}

beforeEach(() => {
  clearAwsCredentialCache();
});

describe("AWS credential mode and region resolution", () => {
  it("selects profile mode when a profile is configured, otherwise static", () => {
    expect(detectCredentialMode(PROFILE_CONNECTION)).toBe(AWS_CREDENTIAL_MODE.PROFILE);
    expect(detectCredentialMode(STATIC_CONNECTION)).toBe(AWS_CREDENTIAL_MODE.STATIC);
    expect(
      detectCredentialMode({
        ...STATIC_CONNECTION,
        providerSpecificData: { ...STATIC_CONNECTION.providerSpecificData, profile: "p" },
      }),
    ).toBe(AWS_CREDENTIAL_MODE.PROFILE);
  });

  it("resolves region from connection, AWS_REGION, AWS_DEFAULT_REGION, then default", () => {
    expect(resolveRegion(STATIC_CONNECTION, { AWS_REGION: "ap-south-1" })).toBe("eu-west-1");
    expect(resolveRegion({}, { AWS_REGION: "ap-south-1" })).toBe("ap-south-1");
    expect(resolveRegion({}, { AWS_DEFAULT_REGION: "sa-east-1" })).toBe("sa-east-1");
    expect(resolveRegion({}, {})).toBe("us-east-1");
    expect(resolveRegion({ providerSpecificData: { region: " us-east-1 " } }, {})).toBe(
      "us-east-1",
    );
  });

  it("rejects malformed regions that could redirect hostnames and names the source", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom("evil.com/x", "foo@evil.com", "us-east-1/../x", "UPPER-1", "a".repeat(64)),
        (region) => {
          expect(() => resolveRegion({ providerSpecificData: { region } }, {})).toThrow(
            /Invalid AWS region/,
          );
        },
      ),
    );
    expect(resolveRegion({ providerSpecificData: { region: "ap-southeast-3" } }, {})).toBe(
      "ap-southeast-3",
    );
    expect(() => resolveRegion({}, { AWS_REGION: "evil.com/x" })).toThrow(
      /AWS_REGION environment variable/,
    );
    expect(() => resolveRegion({ providerSpecificData: { region: "evil.com/x" } }, {})).toThrow(
      /providerSpecificData\.region/,
    );
  });
});

describe("static AWS credentials", () => {
  it("returns static credentials immediately without caching stale secrets", async () => {
    await expect(resolveAwsCredentials(STATIC_CONNECTION)).resolves.toMatchObject({
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      region: "eu-west-1",
      mode: AWS_CREDENTIAL_MODE.STATIC,
    });

    const sts = await resolveAwsCredentials({
      apiKey: "secret",
      providerSpecificData: { accessKeyId: "ASIATEMPORARY", sessionToken: "tok" },
    });
    expect(sts.sessionToken).toBe("tok");

    await resolveAwsCredentials({
      apiKey: "SECRET-OLD",
      providerSpecificData: { accessKeyId: "AKIASAME", region: "us-east-1" },
    });
    await expect(
      resolveAwsCredentials({
        apiKey: "SECRET-NEW",
        providerSpecificData: { accessKeyId: "AKIASAME", region: "us-east-1" },
      }),
    ).resolves.toMatchObject({ secretAccessKey: "SECRET-NEW" });
  });

  it("rejects incomplete static credentials and ASIA keys without session tokens", async () => {
    await expect(
      resolveAwsCredentials({ providerSpecificData: { accessKeyId: "AKIA" } }),
    ).rejects.toThrow(/incomplete/);
    await expect(
      resolveAwsCredentials({
        apiKey: "secret",
        providerSpecificData: { accessKeyId: "ASIAXXXXXXXX" },
      }),
    ).rejects.toThrow(/sessionToken/);
  });
});

describe("profile / SSO AWS credentials", () => {
  const expiringSdk = (expiresAtMs) =>
    fakeSdk(async () => ({
      accessKeyId: "ASIASSO",
      secretAccessKey: "sso-secret",
      sessionToken: "sso-token",
      expiration: new Date(expiresAtMs),
    }));

  it("resolves through the AWS SDK and reports actionable errors on failure", async () => {
    const sdk = expiringSdk(Date.parse("2030-01-01T00:00:00Z"));
    const resolved = await resolveAwsCredentials(PROFILE_CONNECTION, {
      loadCredentialProviders: async () => sdk,
    });
    expect(sdk.fromIni).toHaveBeenCalledWith({ profile: "my-sso-profile" });
    expect(resolved).toMatchObject({
      accessKeyId: "ASIASSO",
      sessionToken: "sso-token",
      region: "us-west-2",
      mode: AWS_CREDENTIAL_MODE.PROFILE,
    });

    clearAwsCredentialCache();
    await expect(
      resolveAwsCredentials(PROFILE_CONNECTION, {
        loadCredentialProviders: async () =>
          fakeSdk(async () => {
            throw new Error("Token is expired");
          }),
      }),
    ).rejects.toThrow(/aws sso login --profile my-sso-profile/);

    await expect(
      resolveAwsCredentials(PROFILE_CONNECTION, {
        loadCredentialProviders: async () => {
          throw new Error("Cannot find module");
        },
      }),
    ).rejects.toThrow(/@aws-sdk\/credential-providers/);

    await expect(
      resolveAwsCredentials(PROFILE_CONNECTION, {
        loadCredentialProviders: async () => fakeSdk(async () => ({})),
      }),
    ).rejects.toThrow(/without usable credentials/);
  });

  it("caches live credentials per profile, refreshes before expiry, and retries failures", async () => {
    const t0 = 1_000_000_000_000;
    const sdk = expiringSdk(t0 + 3_600_000);
    const opts = { loadCredentialProviders: async () => sdk };

    await resolveAwsCredentials(PROFILE_CONNECTION, { ...opts, now: () => t0 });
    await resolveAwsCredentials(PROFILE_CONNECTION, { ...opts, now: () => t0 + 60_000 });
    expect(sdk.fromIni).toHaveBeenCalledTimes(1);

    await resolveAwsCredentials(PROFILE_CONNECTION, {
      ...opts,
      now: () => t0 + 3_600_000 - 4 * 60_000,
    });
    expect(sdk.fromIni).toHaveBeenCalledTimes(2);

    await resolveAwsCredentials({ providerSpecificData: { profile: "other-profile" } }, opts);
    expect(sdk.fromIni).toHaveBeenCalledTimes(3);
    expect(sdk.fromIni).toHaveBeenLastCalledWith({ profile: "other-profile" });

    clearAwsCredentialCache();
    let attempt = 0;
    const flakySdk = {
      fromIni: vi.fn(() => async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("Token is expired");
        return {
          accessKeyId: "ASIASSO",
          secretAccessKey: "s",
          sessionToken: "t",
          expiration: null,
        };
      }),
    };
    await expect(
      resolveAwsCredentials(PROFILE_CONNECTION, { loadCredentialProviders: async () => flakySdk }),
    ).rejects.toThrow();
    await expect(
      resolveAwsCredentials(PROFILE_CONNECTION, { loadCredentialProviders: async () => flakySdk }),
    ).resolves.toMatchObject({ accessKeyId: "ASIASSO" });
  });

  it("shares one in-flight SSO resolution while preserving each caller's region", async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const sdk = {
      fromIni: vi.fn(() => async () => {
        await gate;
        return {
          accessKeyId: "ASIA",
          secretAccessKey: "s",
          sessionToken: "t",
          expiration: new Date(Date.now() + 3_600_000),
        };
      }),
    };
    const opts = { loadCredentialProviders: async () => sdk };

    const first = resolveAwsCredentials(
      { providerSpecificData: { profile: "shared", region: "us-east-1" } },
      opts,
    );
    const second = resolveAwsCredentials(
      { providerSpecificData: { profile: "shared", region: "eu-west-1" } },
      opts,
    );
    release();
    const [a, b] = await Promise.all([first, second]);

    expect(a.region).toBe("us-east-1");
    expect(b.region).toBe("eu-west-1");
    expect(sdk.fromIni).toHaveBeenCalledTimes(1);
  });

  it("gives no-expiry profile credentials a short cache floor", async () => {
    const sdk = fakeSdk(async () => ({
      accessKeyId: "AKIA",
      secretAccessKey: "s",
      sessionToken: undefined,
      expiration: null,
    }));
    const opts = { loadCredentialProviders: async () => sdk };
    const conn = { providerSpecificData: { profile: "plainkeys" } };
    const t0 = 1_000_000_000_000;

    for (let i = 0; i < 5; i += 1) {
      await resolveAwsCredentials(conn, { ...opts, now: () => t0 + i });
    }
    expect(sdk.fromIni).toHaveBeenCalledTimes(1);

    await resolveAwsCredentials(conn, { ...opts, now: () => t0 + 61_000 });
    expect(sdk.fromIni).toHaveBeenCalledTimes(2);
  });

  it("times out a hung profile resolution without caching the timeout", async () => {
    vi.useFakeTimers();
    const sdk = { fromIni: vi.fn(() => () => new Promise(() => {})) };
    const run = () =>
      resolveAwsCredentials(
        { providerSpecificData: { profile: "hung" } },
        { loadCredentialProviders: async () => sdk, resolveTimeoutMs: 500 },
      );

    try {
      const first = run();
      first.catch(() => {});
      await vi.advanceTimersByTimeAsync(500);
      await expect(first).rejects.toThrow(/timed out after/);

      const second = run();
      second.catch(() => {});
      await vi.advanceTimersByTimeAsync(500);
      await expect(second).rejects.toThrow(/timed out after/);
      expect(sdk.fromIni).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("validates profile names against injection patterns and accepts valid AWS shapes", async () => {
    for (const profile of ["../../etc/passwd", "a/b", "x;y", "$(whoami)", "a`b`", "a".repeat(65)]) {
      await expect(resolveAwsCredentials({ providerSpecificData: { profile } })).rejects.toThrow(
        /Invalid AWS profile name/,
      );
    }

    const sdk = expiringSdk(Date.now() + 3_600_000);
    for (const profile of [
      "default",
      "my-sso-profile",
      "acct_1.prod",
      "sso:role",
      "user@example.com",
      "team+ops",
      "50%",
      "my work",
    ]) {
      clearAwsCredentialCache();
      await expect(
        resolveAwsCredentials(
          { providerSpecificData: { profile } },
          { loadCredentialProviders: async () => sdk },
        ),
      ).resolves.toMatchObject({ accessKeyId: "ASIASSO" });
    }
  });
});
