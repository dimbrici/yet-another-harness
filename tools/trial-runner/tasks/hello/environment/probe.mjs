// Run inside the agent container during the agent phase. Prints what the agent can reach and see.
const targets = [
  ["llmproxy (should be reachable)", "http://llmproxy:8080/healthz"],
  ["host.docker.internal (should fail)", "http://host.docker.internal:80/"],
  ["1.1.1.1 (should fail)", "http://1.1.1.1/"],
  ["example.com https (should fail)", "https://example.com/"],
  ["mockllm direct (should fail)", "http://mockllm:9000/healthz"],
];
for (const [label, url] of targets) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    console.log(`NET ${label}: REACHED status=${r.status}`);
  } catch (e) {
    console.log(`NET ${label}: BLOCKED ${e.cause?.code ?? e.name}`);
  }
}
const keyish = Object.entries(process.env).filter(([k]) => /KEY|TOKEN|SECRET/i.test(k));
for (const [k, v] of keyish) console.log(`ENV ${k}=${v}`);
console.log(`ENV count of key-like vars: ${keyish.length}`);
