// Usage: node --env-file=.env check-files.mjs <penId>
const penId = process.argv[2];
if (!penId) {
  console.error('Give a pen ID, e.g. node --env-file=.env check-files.mjs abxLpZx');
  process.exit(1);
}

const res = await fetch(`https://api.codepen.io/v2/pens/${penId}/files`, {
  headers: { Authorization: `Bearer ${process.env.CODEPEN_API_KEY}` },
});
if (!res.ok) {
  console.error(`CodePen ${res.status}: ${await res.text()}`);
  process.exit(1);
}

for (const file of await res.json()) {
  console.log(file.path);
  const isHtml = file.path.endsWith('.html');
  console.log(isHtml ? file.content : (file.content || '(no content)').slice(0, 200));
  console.log('---');
}