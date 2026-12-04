import { readFile, writeFile } from 'node:fs/promises'
import { legalDocuments } from '../shared/src/legal.ts'

const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
for (const document of legalDocuments) {
  const body = `<p>更新日期：${escape(document.updatedAt)}</p><p>${escape(document.intro)}</p>` + document.sections.map((section) => `<section><h2>${escape(section.title)}</h2>${section.paragraphs.map((paragraph) => `<p>${escape(paragraph)}</p>`).join('')}</section>`).join('\n')
  const html = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>T方舟 · ${document.title}</title><link rel="stylesheet" href="./assets/store-info.css"></head>
<body><header>T方舟</header><main><h1>${document.title}</h1>${body}</main><footer><a href="./privacy.html">隐私政策</a> · <a href="./terms.html">用户协议</a> · <a href="./support.html">使用支持</a> · <a href="mailto:249900679@qq.com">联系欧客</a></footer></body>
</html>
`
  const path = new URL(`../app/public/${document.id}.html`, import.meta.url)
  if (process.argv.includes('--check')) {
    if (await readFile(path, 'utf8') !== html) {
      throw new Error(`${document.id}.html 已过期，请运行 pnpm legal:pages`)
    }
  } else {
    await writeFile(path, html)
  }
}
