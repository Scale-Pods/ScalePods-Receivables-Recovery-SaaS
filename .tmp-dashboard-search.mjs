const base = 'https://app.dialnexa.com';
const html = await (await fetch(base)).text();
const scripts = new Set();
for (const match of html.matchAll(/(?:src|href)="([^"]+\.js[^"]*)"/g)) {
  scripts.add(match[1].startsWith('http') ? match[1] : `${base}${match[1]}`);
}
console.log('SCRIPTS:', scripts.size);

const patterns = ['voice-preview', 'voice_preview', 'preview_url', 'previewUrl', '/v1/voices', 'recording', 'tts', 'synthesize', 'sample_url'];
let checked = 0;
for (const url of scripts) {
  if (checked >= 80) break;
  checked += 1;
  let text = '';
  try {
    text = await (await fetch(url)).text();
  } catch {
    continue;
  }
  for (const pattern of patterns) {
    if (!text.includes(pattern)) continue;
    let index = text.indexOf(pattern);
    let shown = 0;
    while (index !== -1 && shown < 2) {
      const start = Math.max(0, index - 160);
      const end = Math.min(text.length, index + pattern.length + 220);
      console.log(`\n[${url.split('/').pop()}] ${pattern}`);
      console.log(text.slice(start, end).replace(/\s+/g, ' '));
      index = text.indexOf(pattern, index + pattern.length);
      shown += 1;
    }
  }
}
console.log('CHECKED:', checked);
