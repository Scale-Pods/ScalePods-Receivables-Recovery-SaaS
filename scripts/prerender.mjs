import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const ssrOutDir = path.join(rootDir, '.prerender-tmp');

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function main() {
  const templatePath = path.join(distDir, 'index.html');
  if (!fs.existsSync(templatePath)) {
    throw new Error(`Missing built template at ${templatePath}`);
  }
  const template = fs.readFileSync(templatePath, 'utf8');

  await build({
    configFile: path.join(rootDir, 'vite.config.ts'),
    logLevel: 'silent',
    build: {
      ssr: path.join(rootDir, 'src/prerender.tsx'),
      outDir: ssrOutDir,
      emptyOutDir: true,
      rollupOptions: {
        output: {
          format: 'esm',
          entryFileNames: 'prerender.mjs',
        },
      },
    },
  });

  try {
    const ssrEntryUrl = pathToFileURL(path.join(ssrOutDir, 'prerender.mjs')).href;
    const { renderRoute } = await import(ssrEntryUrl);

    const routes = [
      { route: '/', outFile: path.join(distDir, 'index.html') },
      { route: '/privacy-policy', outFile: path.join(distDir, 'privacy-policy', 'index.html') },
      { route: '/terms-of-service', outFile: path.join(distDir, 'terms-of-service', 'index.html') },
    ];

    for (const { route, outFile } of routes) {
      const { html, title, description } = renderRoute(route);
      let pageHtml = template.replace(
        '<div id="root"></div>',
        `<div id="root">${html}</div>`
      );
      pageHtml = pageHtml.replace(
        /<title>[\s\S]*?<\/title>/,
        `<title>${escapeHtml(title)}</title>`
      );
      pageHtml = pageHtml.replace(
        /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/,
        `<meta name="description" content="${escapeAttr(description)}" />`
      );

      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, pageHtml, 'utf8');
      console.log(`Prerendered ${route} -> ${path.relative(rootDir, outFile)}`);
    }
  } finally {
    fs.rmSync(ssrOutDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Prerender failed:', err);
  process.exit(1);
});
