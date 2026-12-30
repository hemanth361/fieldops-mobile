/**
 * Dispatch texts technicians links to orders. Accept the custom scheme and the universal/app link host only;
 * anything else is ignored rather than navigated (open-redirect / phishing hygiene).
 */
export type Route = { screen: 'order'; orderId: string } | { screen: 'today' } | { screen: 'sync' };

const ORDER_ID = /^wo-[A-Za-z0-9-]{1,40}$/;
export const APP_LINK_HOSTS = ['fieldops.example.com'];

export function parseDeepLink(url: string): Route | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  let segments: string[];
  if (u.protocol === 'fieldops:') {
    segments = [u.hostname, ...u.pathname.split('/')].filter(Boolean);
  } else if (u.protocol === 'https:' && APP_LINK_HOSTS.includes(u.hostname)) {
    segments = u.pathname.split('/').filter(Boolean);
    if (segments[0] === 'app') segments = segments.slice(1);
  } else {
    return null;
  }
  const [head, id, ...rest] = segments.map(decodeURIComponent);
  if (rest.length) return null;
  if ((head === 'order' || head === 'orders') && id && ORDER_ID.test(id)) return { screen: 'order', orderId: id };
  if (head === 'today' && !id) return { screen: 'today' };
  if (head === 'sync' && !id) return { screen: 'sync' };
  return null;
}
