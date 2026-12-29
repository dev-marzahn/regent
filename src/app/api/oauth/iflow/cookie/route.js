import { NextResponse } from "next/server";
import { refusedSignIn } from "@/lib/oauth/refusedSignIn";
import { secretsInCookie } from "@/lib/oauth/signInSecrets";
import { createProviderConnection } from "@/models";
import { runWithoutLeakingSecrets } from "open-sse/utils/logWithoutSecrets.js";

async function readBodyWithoutQuotingIt(request) {
  try {
    return await request.json();
  } catch {
    throw new Error("Invalid request body");
  }
}

async function refreshApiKey(normalizedCookie) {
  const getResponse = await fetch("https://platform.iflow.cn/api/openapi/apikey", {
    method: "GET",
    headers: {
      "Cookie": normalizedCookie,
      "Accept": "application/json, text/plain, */*",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      "Accept-Encoding": "gzip, deflate, br",
      "Connection": "keep-alive",
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
    },
  });
  if (!getResponse.ok) {
    throw refusedSignIn(`Failed to fetch API key info: ${await getResponse.text()}`, getResponse.status);
  }

  const getResult = await getResponse.json();
  if (!getResult.success) throw refusedSignIn(`API key fetch failed: ${getResult.message}`, 400);

  const keyData = getResult.data;
  if (!keyData.name) throw refusedSignIn("Missing name in API key info", 400);

  const postResponse = await fetch("https://platform.iflow.cn/api/openapi/apikey", {
    method: "POST",
    headers: {
      "Cookie": normalizedCookie,
      "Content-Type": "application/json",
      "Accept": "application/json, text/plain, */*",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      "Accept-Encoding": "gzip, deflate, br",
      "Connection": "keep-alive",
      "Origin": "https://platform.iflow.cn",
      "Referer": "https://platform.iflow.cn/",
    },
    body: JSON.stringify({ name: keyData.name }),
  });
  if (!postResponse.ok) {
    throw refusedSignIn(`Failed to refresh API key: ${await postResponse.text()}`, postResponse.status);
  }

  const postResult = await postResponse.json();
  if (!postResult.success) throw refusedSignIn(`API key refresh failed: ${postResult.message}`, 400);

  const refreshedKey = postResult.data;
  if (!refreshedKey.apiKey) throw refusedSignIn("Missing API key in response", 400);
  return { ...refreshedKey, name: refreshedKey.name || keyData.name };
}

/**
 * iFlow Cookie-Based Authentication
 * POST /api/oauth/iflow/cookie
 * Body: { cookie: "BXAuth=xxx; ..." }
 */
export async function POST(request) {
  try {
    const { cookie } = await readBodyWithoutQuotingIt(request);

    if (!cookie || typeof cookie !== "string") {
      return NextResponse.json({ error: "Cookie is required" }, { status: 400 });
    }

    // Normalize cookie
    const trimmed = cookie.trim();
    if (!trimmed.includes("BXAuth=")) {
      return NextResponse.json({ error: "Cookie must contain BXAuth field" }, { status: 400 });
    }

    let normalizedCookie = trimmed;
    if (!normalizedCookie.endsWith(";")) {
      normalizedCookie += ";";
    }

    const refreshedKey = await runWithoutLeakingSecrets(null, secretsInCookie(normalizedCookie), () =>
      refreshApiKey(normalizedCookie));

    // Extract only BXAuth from cookie
    const bxAuthMatch = normalizedCookie.match(/BXAuth=([^;]+)/);
    const bxAuth = bxAuthMatch ? bxAuthMatch[1] : "";
    const cookieToSave = bxAuth ? `BXAuth=${bxAuth};` : "";

    // Save to database
    const connection = await createProviderConnection({
      provider: "iflow",
      authType: "cookie",
      name: refreshedKey.name,
      email: refreshedKey.name,
      apiKey: refreshedKey.apiKey,
      providerSpecificData: {
        cookie: cookieToSave,
        expireTime: refreshedKey.expireTime,
      },
      testStatus: "active",
      isActive: true,
    });

    return NextResponse.json({
      success: true,
      connection: {
        id: connection.id,
        provider: connection.provider,
        email: connection.email,
        apiKey: refreshedKey.apiKey.substring(0, 10) + "...", // masked
        expireTime: refreshedKey.expireTime,
      },
    });
  } catch (error) {
    console.error("iFlow cookie auth error:", error);
    return NextResponse.json({ error: error.message }, { status: error.status || 500 });
  }
}
