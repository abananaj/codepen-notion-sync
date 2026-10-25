// Fetches each pen's screenshot the way Notion would (no browser, no cookies).
const res = await fetch('https://api.codepen.io/v2/pens?per_page=100', {
  headers: { Authorization: `Bearer ${process.env.CODEPEN_API_KEY}` },
});

for (const pen of await res.json()) {
  const url = pen.screenshot_urls?.large;
  if (!url) {
    console.log(`${pen.editor}\t(no screenshot)\t${pen.title}`);
    continue;
  }
  const start = Date.now();
  const shot = await fetch(url);
  const ms = Date.now() - start;
  console.log(
    `${pen.editor}\t${shot.status}\t${shot.headers.get('content-type')}\t${ms}ms\t${new URL(url).host}\t${pen.title}`,
  );
}