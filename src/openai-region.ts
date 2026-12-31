import type { RequestUrlResponse } from "obsidian";

const routes = new WeakMap<object, { key: string; host?: string }>();
const regionalHost = /(?:^|\s)["'`(]?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.api\.openai\.com)["'`)]?[.,;!?]?(?=\s|$)/i;

function suggestedHost(response: RequestUrlResponse): string | undefined {
  if (response.status < 400) return;
  try {
    const error = response.json?.error;
    if (error?.code !== "incorrect_hostname" || typeof error.message !== "string") return;
    return regionalHost.exec(error.message)?.[1].toLowerCase();
  } catch {
    return;
  }
}

export async function requestDirectOpenAi(
  session: object, key: string, url: string, send: (url: string) => Promise<RequestUrlResponse>
): Promise<RequestUrlResponse> {
  let route = routes.get(session);
  if (route?.key !== key) {
    route = { key };
    routes.set(session, route);
  }

  const endpoint = new URL(url);
  endpoint.protocol = "https:";
  if (route.host) endpoint.hostname = route.host;
  const response = await send(endpoint.href);
  const host = suggestedHost(response);
  if (!host || host === endpoint.hostname) return response;

  route.host = host;
  endpoint.hostname = host;
  return send(endpoint.href);
}
