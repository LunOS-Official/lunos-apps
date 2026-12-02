import { commitIter } from "@huggingface/hub";
import { HF_BUCKET, hfPath, hfUrl } from "./policy.js";

const bucketRepo = Object.freeze({ type: "bucket", name: HF_BUCKET });
const failure = (message, code = "HF_UPLOAD_FAILED", status = 502) => Object.assign(Error(message), { code, status });

export function requireHfSecret(env) {
  const token = typeof env.HF_VAULT_SECRET === "string" ? env.HF_VAULT_SECRET.trim() : "";
  if (!token) throw failure("HF storage is not configured. Set the HF_VAULT_SECRET Worker secret; media will not be uploaded to GitHub.", "HF_NOT_CONFIGURED", 503);
  return token;
}

async function bucketOperation(env, operations) {
  const accessToken = requireHfSecret(env);
  const signal = AbortSignal.timeout(120000);
  const hfFetch = async (input, init = {}) => {
    const response = await fetch(input, {
      ...init, redirect: "manual",
      signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal
    });
    if (response.status >= 300 && response.status < 400) throw failure("HF storage returned an unexpected redirect; credentials were not forwarded.");
    return response;
  };
  try {
    for await (const event of commitIter({ repo: bucketRepo, accessToken, operations, title: "Lun Store files", fetch: hfFetch, abortSignal: signal, useWebWorkers: false })) {
      if (event.state === "error") throw failure("Hugging Face rejected a bucket file operation.");
    }
  } catch (error) {
    if (error.code === "HF_UPLOAD_FAILED") throw error;
    throw failure("HF bucket operation failed. Check HF_VAULT_SECRET write access to lunos-official/lun-store and retry. No GitHub media fallback was used.");
  }
}

export async function uploadHfFile(env, path, content) {
  if (hfPath(hfUrl(path)) !== path) throw failure("Invalid HF file path.", "HF_INVALID_PATH", 400);
  await bucketOperation(env, [{ operation: "addOrUpdate", path, content }]);
  try {
    const response = await fetch(hfUrl(path), { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(30000) });
    const size = response.headers.get("x-linked-size") ?? response.headers.get("content-length");
    if (!response.ok || size === null || Number(size) !== content.size) throw failure("The HF file could not be verified for public download. Catalog publication was stopped.", "HF_VERIFY_FAILED");
  } catch (error) {
    if (error.code === "HF_VERIFY_FAILED") throw error;
    throw failure("HF public download verification failed. Retry after checking bucket visibility and connectivity.", "HF_VERIFY_FAILED");
  }
  return hfUrl(path);
}

export async function deleteHfFiles(env, paths) {
  if (!paths.length) return;
  if (paths.some(path => hfPath(hfUrl(path)) !== path)) throw failure("Invalid HF file path.", "HF_INVALID_PATH", 400);
  await bucketOperation(env, paths.map(path => ({ operation: "delete", path })));
}
