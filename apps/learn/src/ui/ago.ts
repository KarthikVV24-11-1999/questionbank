/** How long ago something was, as a person says it: "2 hours ago", and the date once it is more than a month back. */
export function ago(instant: string, nowMs: number): string {
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(instant)) / 1_000));
  const said = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? '' : 's'} ago`;
  if (seconds < 60) return 'just now';
  if (seconds < 3_600) return said(Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return said(Math.floor(seconds / 3_600), 'hour');
  if (seconds < 30 * 86_400) return said(Math.floor(seconds / 86_400), 'day');
  return new Date(instant).toLocaleDateString('en-IN', { dateStyle: 'medium' });
}
