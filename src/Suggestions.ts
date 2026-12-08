export function suggestionAllowed(guild: string | undefined, role: string | undefined, actual: string | null, roles: string[], bot: boolean) {
  return !!guild && guild === actual && !bot && (!role || roles.includes(role));
}

export function makeSuggestionURL(origin: string, token: string) {
  if (!/^[A-Za-z0-9_-]{32}\.[a-f0-9]{64}$/.test(token)) throw new Error('Invalid invitation');
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Invalid intake origin');
  url.hash = `invite=${token}`;
  return url.href;
}
