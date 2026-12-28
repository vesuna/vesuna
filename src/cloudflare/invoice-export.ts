import type { Page } from 'playwright-core';

// Read the browser-generated file before the page revokes its object URL.
export async function downloadInvoice(page: Page) {
  const button = page.getByRole('button', { name: 'Download JSON', exact: true });
  await button.waitFor({ timeout: 12000 });
  await page.waitForLoadState('load', { timeout: 15000 }).catch(() => undefined);
  return page.evaluate(async () => {
    const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Download JSON');
    if (!button) throw Error('Missing export');
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Export timed out')), 12000);
      const create = URL.createObjectURL;
      const click = HTMLAnchorElement.prototype.click;

      URL.createObjectURL = (file) => {
        if (file instanceof Blob && file.size <= 5000000) {
          void file.text().then((text) => {
            if (text.trimStart().startsWith('{') && text.includes('"invoice"')) {
              clearTimeout(timer);
              resolve(text);
            }
          });
        }
        return create.call(URL, file);
      };
      HTMLAnchorElement.prototype.click = function () {
        if (this.download && this.href.startsWith('data:') && this.href.length <= 7000000) {
          const comma = this.href.indexOf(',');
          const data = this.href.slice(comma + 1);
          clearTimeout(timer);
          resolve(
            this.href.slice(0, comma).includes(';base64')
              ? new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))
              : decodeURIComponent(data),
          );
          return;
        }
        return click.call(this);
      };
      button.click();
    });
  });
}
