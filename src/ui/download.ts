// Local downloads: a Blob URL created and revoked in the page. No network request.
export function downloadBytes(name: string, mime: string, data: Uint8Array | string): void {
  const blob = new Blob([typeof data === 'string' ? data : data.slice()], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
