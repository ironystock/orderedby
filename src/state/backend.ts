import { createHash, createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  type GuildState,
  createEmptyState,
  guildStateSchema,
  loadGuildState,
  saveGuildState,
} from "./store.js";

export interface StateBackend {
  readonly uri: string;
  load(guildId: string, blueprintId: string): Promise<{ state: GuildState; exists: boolean }>;
  save(state: GuildState): Promise<void>;
}

export interface S3BackendConfig {
  bucket: string;
  key: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  fetchImpl?: typeof fetch;
}

function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function encodeS3Key(key: string): string {
  return key
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

export function parseS3Uri(uri: string): { bucket: string; key: string } {
  if (!uri.startsWith("s3://")) {
    throw new Error(`Invalid S3 URI (must start with s3://): ${uri}`);
  }
  const withoutScheme = uri.slice("s3://".length);
  const slashIdx = withoutScheme.indexOf("/");
  if (slashIdx <= 0 || slashIdx === withoutScheme.length - 1) {
    throw new Error(`Invalid S3 URI (expected s3://<bucket>/<key>): ${uri}`);
  }
  return {
    bucket: withoutScheme.slice(0, slashIdx),
    key: withoutScheme.slice(slashIdx + 1),
  };
}

export function signAwsV4Request(params: {
  method: "GET" | "PUT";
  url: URL;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  body: string;
  headers?: Record<string, string>;
  now?: Date;
}): Record<string, string> {
  const now = params.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(params.body);

  const canonicalHeadersMap: Record<string, string> = {
    host: params.url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (params.sessionToken) {
    canonicalHeadersMap["x-amz-security-token"] = params.sessionToken;
  }
  for (const [k, v] of Object.entries(params.headers ?? {})) {
    canonicalHeadersMap[k.toLowerCase()] = v.trim();
  }

  const sortedKeys = Object.keys(canonicalHeadersMap).sort();
  const canonicalHeaders = sortedKeys
    .map((k) => `${k}:${canonicalHeadersMap[k]}\n`)
    .join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalRequest = [
    params.method,
    params.url.pathname || "/",
    params.url.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${params.region}/${params.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, params.service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  return {
    ...canonicalHeadersMap,
    Authorization: `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export class LocalFileStateBackend implements StateBackend {
  public readonly uri: string;
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    this.uri = this.filePath;
  }

  public async load(
    guildId: string,
    blueprintId: string,
  ): Promise<{ state: GuildState; exists: boolean }> {
    const exists = existsSync(this.filePath);
    return {
      state: loadGuildState(this.filePath, guildId, blueprintId),
      exists,
    };
  }

  public async save(state: GuildState): Promise<void> {
    saveGuildState(this.filePath, state);
  }
}

export class S3StateBackend implements StateBackend {
  public readonly uri: string;
  private readonly cfg: S3BackendConfig;
  private lastETag: string | null = null;

  constructor(cfg: S3BackendConfig) {
    this.cfg = cfg;
    this.uri = `s3://${cfg.bucket}/${cfg.key}`;
  }

  private buildObjectUrl(): URL {
    const encodedKey = encodeS3Key(this.cfg.key);
    if (this.cfg.endpoint) {
      const base = this.cfg.endpoint.replace(/\/+$/, "");
      return new URL(`${base}/${this.cfg.bucket}/${encodedKey}`);
    }
    return new URL(
      `https://${this.cfg.bucket}.s3.${this.cfg.region}.amazonaws.com/${encodedKey}`,
    );
  }

  public async load(
    guildId: string,
    blueprintId: string,
  ): Promise<{ state: GuildState; exists: boolean }> {
    const url = this.buildObjectUrl();
    const headers = signAwsV4Request({
      method: "GET",
      url,
      region: this.cfg.region,
      service: "s3",
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      sessionToken: this.cfg.sessionToken,
      body: "",
    });

    const fetcher = this.cfg.fetchImpl ?? fetch;
    const res = await fetcher(url, { method: "GET", headers });
    if (res.status === 404) {
      this.lastETag = null;
      return { state: createEmptyState(guildId, blueprintId), exists: false };
    }
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      throw new Error(`Failed to load state from ${this.uri} (HTTP ${res.status}): ${bodyText}`);
    }

    this.lastETag = res.headers.get("etag");
    const raw = JSON.parse(await res.text());
    return { state: guildStateSchema.parse(raw), exists: true };
  }

  public async save(state: GuildState): Promise<void> {
    const url = this.buildObjectUrl();
    const updated: GuildState = {
      ...state,
      updatedAt: new Date().toISOString(),
    };
    const body = `${JSON.stringify(updated, null, 2)}\n`;
    const extraHeaders: Record<string, string> = {
      "content-type": "application/json",
    };
    if (this.lastETag) {
      extraHeaders["if-match"] = this.lastETag;
    }

    const headers = signAwsV4Request({
      method: "PUT",
      url,
      region: this.cfg.region,
      service: "s3",
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      sessionToken: this.cfg.sessionToken,
      body,
      headers: extraHeaders,
    });

    const fetcher = this.cfg.fetchImpl ?? fetch;
    const res = await fetcher(url, { method: "PUT", headers, body });
    if (res.status === 412) {
      throw new Error(
        `State write conflict on ${this.uri} (ETag mismatch — another process updated state concurrently). Re-run plan/apply.`,
      );
    }
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      throw new Error(`Failed to save state to ${this.uri} (HTTP ${res.status}): ${bodyText}`);
    }
    this.lastETag = res.headers.get("etag") ?? this.lastETag;
  }
}

export function createStateBackend(
  uriOrPath: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: typeof fetch,
): StateBackend {
  if (uriOrPath.startsWith("s3://")) {
    const { bucket, key } = parseS3Uri(uriOrPath);
    const accessKeyId =
      env.ORDEREDBY_S3_ACCESS_KEY_ID?.trim() || env.AWS_ACCESS_KEY_ID?.trim();
    const secretAccessKey =
      env.ORDEREDBY_S3_SECRET_ACCESS_KEY?.trim() || env.AWS_SECRET_ACCESS_KEY?.trim();
    if (!accessKeyId || !secretAccessKey) {
      throw new Error(
        `S3 state backend (${uriOrPath}) requires AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY (or ORDEREDBY_S3_ACCESS_KEY_ID/ORDEREDBY_S3_SECRET_ACCESS_KEY).`,
      );
    }
    const endpoint =
      env.ORDEREDBY_S3_ENDPOINT?.trim() || env.AWS_ENDPOINT_URL?.trim() || undefined;
    const region =
      env.ORDEREDBY_S3_REGION?.trim() ||
      env.AWS_REGION?.trim() ||
      (endpoint ? "auto" : "us-east-1");
    return new S3StateBackend({
      bucket,
      key,
      region,
      endpoint,
      accessKeyId,
      secretAccessKey,
      sessionToken: env.AWS_SESSION_TOKEN?.trim() || undefined,
      fetchImpl,
    });
  }

  const localPath = uriOrPath.startsWith("file://")
    ? new URL(uriOrPath).pathname
    : uriOrPath;
  return new LocalFileStateBackend(localPath);
}
