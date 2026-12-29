import { NextResponse } from "next/server";
import { createProviderConnection } from "@/models";
import { refusedSignIn } from "@/lib/oauth/refusedSignIn";
import { runWithoutLeakingSecrets } from "open-sse/utils/logWithoutSecrets.js";

const GITLAB_DEFAULT_BASE = "https://gitlab.com";

async function fetchTokenOwner(base, token) {
  const response = await fetch(`${base}/api/v4/user`, {
    headers: { "Private-Token": token, Accept: "application/json" },
  });
  if (!response.ok) throw refusedSignIn(`GitLab token verification failed: ${await response.text()}`, 401);
  return response.json();
}

/**
 * POST /api/oauth/gitlab/pat
 * Authenticate GitLab Duo with a Personal Access Token (PAT)
 */
export async function POST(request) {
  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    const { token, baseUrl } = body;
    if (!token?.trim()) {
      return NextResponse.json({ error: "Personal Access Token is required" }, { status: 400 });
    }

    const base = (baseUrl?.trim() || GITLAB_DEFAULT_BASE).replace(/\/$/, "");

    const user = await runWithoutLeakingSecrets(null, [token.trim()], () => fetchTokenOwner(base, token.trim()));
    const email = user.email || user.public_email || "";

    await createProviderConnection({
      provider: "gitlab",
      authType: "oauth",
      accessToken: token.trim(),
      refreshToken: null,
      expiresAt: null,
      email,
      displayName: user.name || user.username || email,
      testStatus: "active",
      providerSpecificData: {
        username: user.username || "",
        email,
        name: user.name || "",
        baseUrl: base,
        authKind: "personal_access_token",
      },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("GitLab PAT auth error:", error);
    return NextResponse.json({ error: error.message }, { status: error.status || 500 });
  }
}
