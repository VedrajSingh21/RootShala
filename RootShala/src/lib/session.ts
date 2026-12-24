// Session bearer lives only in this tab's memory; never persisted to localStorage.
let sessionToken: string | null = null;
export function setSessionToken(token: string | null) { sessionToken = token; }
export function authFetch(input: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (sessionToken) headers.set("Authorization", `Bearer ${sessionToken}`);
  else headers.delete("Authorization");
  return fetch(input, { ...init, headers, cache: "no-store" });
}
