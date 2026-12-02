import { DEFAULT_HOSTED_APP_URL } from "./connectAuth.ts";
import { parseUrl } from "./url.ts";

export const PROMPT_LINK_MAX_PROMPT_LENGTH = 8_000;

export interface PromptLinkRepository {
  readonly host: string;
  readonly owner: string;
  readonly name: string;
}

export interface PromptLinkPullRequest extends PromptLinkRepository {
  readonly number: number;
}

export interface LinkedPrompt {
  readonly text: string;
  readonly hiddenCharacters: number;
}

export type NewThreadLink =
  | {
      readonly kind: "new";
      readonly prompt: LinkedPrompt;
      readonly repository: PromptLinkRepository | null;
      readonly provider: string | null;
      readonly model: string | null;
    }
  | {
      readonly kind: "pull-request";
      readonly pullRequest: PromptLinkPullRequest;
      readonly prompt: LinkedPrompt | null;
    };

export type PromptLinkResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

// Hidden characters let models read instructions invisible to the person reviewing the prompt.
const HIDDEN_CHARACTERS =
  // oxlint-disable-next-line no-misleading-character-class -- these are the characters it removes.
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0D\uFEFF\uFFA0\uFFF0-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;
// Numeric emoji ranges because Hermes lacks Unicode property escapes.
const isEmojiPart = (codePoint: number | undefined) =>
  codePoint !== undefined &&
  ((codePoint >= 0x1f000 && codePoint <= 0x1faff) ||
    (codePoint >= 0x2190 && codePoint <= 0x2bff) ||
    codePoint === 0xfe0f);

export function sanitizeLinkedPrompt(raw: string): LinkedPrompt {
  let hiddenCharacters = 0;
  const visible = Array.from(
    raw.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(HIDDEN_CHARACTERS, () => {
      hiddenCharacters++;
      return "";
    }),
  );
  const text = visible
    .filter((character, index) => {
      if (character !== "\u200D") return true;
      const kept =
        isEmojiPart(visible[index - 1]?.codePointAt(0)) &&
        isEmojiPart(visible[index + 1]?.codePointAt(0));
      if (!kept) hiddenCharacters++;
      return kept;
    })
    .join("");
  return { text: text.trim(), hiddenCharacters };
}

// A bare `owner/name` is GitHub's; any other host, such as GitHub Enterprise, needs a full URL.
const GITHUB_HOST = "github.com";
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
// No userinfo or port: the host is shown to the user as where a clone would come from.
const URL_PREFIX = String.raw`^https?:\/\/([^/?#@:]+)\/([^/?#]+)\/([^/?#]+)`;
const REPOSITORY_URL = new RegExp(String.raw`${URL_PREFIX}\/?(?:[?#].*)?$`, "i");
const PULL_REQUEST_URL = new RegExp(String.raw`${URL_PREFIX}\/pull\/(\d+)(?:[/?#].*)?$`, "i");

function repositoryOf(host: string, owner: string, name: string): PromptLinkRepository | null {
  const lowerHost = host.toLowerCase();
  const normalizedHost = lowerHost === `www.${GITHUB_HOST}` ? GITHUB_HOST : lowerHost;
  const trimmedName = name.replace(/\.git$/i, "");
  if (!HOST.test(normalizedHost) || !OWNER.test(owner) || !NAME.test(trimmedName)) return null;
  if (/^\.+$/.test(trimmedName)) return null;
  return { host: normalizedHost, owner, name: trimmedName };
}

export function parsePromptLinkRepository(value: string): PromptLinkRepository | null {
  const trimmed = value.trim();
  const url = REPOSITORY_URL.exec(trimmed);
  if (url?.[1] && url[2] && url[3]) return repositoryOf(url[1], url[2], url[3]);
  const short = /^([^/\s]+)\/([^/\s]+)$/.exec(trimmed);
  return short?.[1] && short[2] ? repositoryOf(GITHUB_HOST, short[1], short[2]) : null;
}

function parsePromptLinkPullRequest(value: string): PromptLinkPullRequest | null {
  const trimmed = value.trim();
  const url = PULL_REQUEST_URL.exec(trimmed);
  const short = url ? null : /^([^/\s#]+)\/([^/\s#]+)(?:\/|#)(\d+)$/.exec(trimmed);
  const [host, owner, name, number] = url
    ? [url[1], url[2], url[3], url[4]]
    : [GITHUB_HOST, short?.[1], short?.[2], short?.[3]];
  if (!host || !owner || !name || !number) return null;
  const repository = repositoryOf(host, owner, name);
  const parsedNumber = Number(number);
  return repository && Number.isSafeInteger(parsedNumber) && parsedNumber > 0
    ? { ...repository, number: parsedNumber }
    : null;
}

/** `owner/name` on GitHub; with its host anywhere else, so a link can't pass one off as the other. */
export function promptLinkRepositoryLabel(repository: PromptLinkRepository): string {
  const path = `${repository.owner}/${repository.name}`;
  return repository.host === GITHUB_HOST ? path : `${repository.host}/${path}`;
}

export function promptLinkRepositoryCloneUrl(repository: PromptLinkRepository): string {
  return `https://${repository.host}/${repository.owner}/${repository.name}.git`;
}

export function promptLinkPullRequestUrl(pullRequest: PromptLinkPullRequest): string {
  return `https://${pullRequest.host}/${pullRequest.owner}/${pullRequest.name}/pull/${pullRequest.number}`;
}

export type PromptLinkError =
  | "prompt-too-long"
  | "prompt-only-hidden"
  | "unreadable-pull-request"
  | "missing-prompt"
  | "unreadable-repository";

function englishPromptLinkError(error: PromptLinkError): string {
  switch (error) {
    case "prompt-too-long":
      return `This prompt is longer than ${PROMPT_LINK_MAX_PROMPT_LENGTH.toLocaleString("en-US")} characters, so T3 Code did not open it.`;
    case "prompt-only-hidden":
      return "This prompt had only hidden characters, so it may be malicious. T3 Code did not open it.";
    case "unreadable-pull-request":
      return "This link names a pull request T3 Code cannot read.";
    case "missing-prompt":
      return "This link has no prompt.";
    case "unreadable-repository":
      return "This link names a repository T3 Code cannot read.";
  }
}

function readPrompt(
  params: URLSearchParams,
  describe: (error: PromptLinkError) => string,
): PromptLinkResult<LinkedPrompt | null> {
  const raw = params.get("prompt");
  if (raw === null) return { ok: true, value: null };
  if (raw.length > PROMPT_LINK_MAX_PROMPT_LENGTH) {
    return { ok: false, error: describe("prompt-too-long") };
  }
  const prompt = sanitizeLinkedPrompt(raw);
  if (prompt.text.length === 0 && prompt.hiddenCharacters > 0) {
    return { ok: false, error: describe("prompt-only-hidden") };
  }
  return { ok: true, value: prompt.text.length > 0 ? prompt : null };
}

const optionalParam = (params: URLSearchParams, key: string) => params.get(key)?.trim() || null;

export function parseNewThreadLink(
  search: string,
  describe: (error: PromptLinkError) => string = englishPromptLinkError,
): PromptLinkResult<NewThreadLink> {
  const params = new URLSearchParams(search);
  const prompt = readPrompt(params, describe);
  if (!prompt.ok) return prompt;
  const pr = params.get("pr");
  if (pr !== null) {
    const pullRequest = parsePromptLinkPullRequest(pr);
    if (pullRequest === null) {
      return { ok: false, error: describe("unreadable-pull-request") };
    }
    return { ok: true, value: { kind: "pull-request", pullRequest, prompt: prompt.value } };
  }
  if (prompt.value === null) return { ok: false, error: describe("missing-prompt") };
  const repo = params.get("repo");
  const repository = repo === null ? null : parsePromptLinkRepository(repo);
  if (repo !== null && repository === null) {
    return { ok: false, error: describe("unreadable-repository") };
  }
  return {
    ok: true,
    value: {
      kind: "new",
      prompt: prompt.value,
      repository,
      provider: optionalParam(params, "provider")?.toLowerCase() ?? null,
      model: optionalParam(params, "model"),
    },
  };
}

export function parseThreadLinkPrompt(
  search: string,
  describe: (error: PromptLinkError) => string = englishPromptLinkError,
): PromptLinkResult<LinkedPrompt | null> {
  return readPrompt(new URLSearchParams(search), describe);
}

export function withoutPromptLinkParams(search: string): string {
  const params = new URLSearchParams(search);
  for (const key of ["prompt", "repo", "pr", "provider", "model"]) params.delete(key);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

export function buildNewThreadLink(input: {
  readonly prompt: string;
  readonly repository?: PromptLinkRepository | null;
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly origin?: string;
}): string {
  const url = new URL("/new", input.origin ?? DEFAULT_HOSTED_APP_URL);
  url.searchParams.set("prompt", input.prompt);
  if (input.repository) {
    const { host, owner, name } = input.repository;
    url.searchParams.set(
      "repo",
      host === GITHUB_HOST ? `${owner}/${name}` : `https://${host}/${owner}/${name}`,
    );
  }
  if (input.provider) url.searchParams.set("provider", input.provider);
  if (input.provider && input.model) url.searchParams.set("model", input.model);
  return url.toString();
}

const APP_SCHEME = /^t3code(?:-[a-z]+)?:$/;
const THREAD_PATH = /^\/([^/]+)\/([^/]+)\/?$/;

export function promptLinkAppPath(
  value: string,
  hostedAppUrl: string = DEFAULT_HOSTED_APP_URL,
): string | null {
  const url = parseUrl(value);
  if (!url) return null;
  if (APP_SCHEME.test(url.protocol)) {
    if (url.host === "new" && (url.pathname === "" || url.pathname === "/")) {
      return `/new${url.search}`;
    }
    const thread = url.host === "threads" ? THREAD_PATH.exec(url.pathname) : null;
    return thread ? `/${thread[1]}/${thread[2]}${url.search}` : null;
  }
  if (url.origin !== parseUrl(hostedAppUrl)?.origin) return null;
  if (url.pathname === "/new" || url.pathname === "/new/") return `/new${url.search}`;
  // The web app's own thread route is a link only with a prompt, so reloading a tab never asks.
  const thread = url.pathname.startsWith("/threads/")
    ? THREAD_PATH.exec(url.pathname.slice("/threads".length))
    : url.searchParams.has("prompt")
      ? THREAD_PATH.exec(url.pathname)
      : null;
  return thread ? `/${thread[1]}/${thread[2]}${url.search}` : null;
}

export function promptLinkDeepLink(appPath: string, scheme = "t3code"): string {
  const url = new URL(appPath, "https://app.invalid");
  const host = url.pathname === "/new" ? "new" : `threads${url.pathname}`;
  return `${scheme}://${host}${url.search}`;
}
