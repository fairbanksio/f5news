const http = require("node:http");
const https = require("node:https");
const { pipeline } = require("node:stream");
const zlib = require("node:zlib");

const responseBody = (response, method) => {
  if (method === "HEAD" || [204, 304].includes(response.statusCode)) return response;
  let decoder;
  switch (response.headers["content-encoding"]?.toLowerCase()) {
    case "gzip":
    case "x-gzip": decoder = zlib.createGunzip(); break;
    case "deflate": decoder = zlib.createInflate(); break;
    case "br": decoder = zlib.createBrotliDecompress(); break;
    default: return response;
  }
  // Stopping at the decoded byte limit must also close the underlying response.
  return pipeline(response, decoder, () => {});
};

// The caller checks the destination and charges each redirect separately.
module.exports = async function publisherFetch(url, { method = "GET", agent, headers, signal }) {
  const target = new URL(url);
  if (!["https:", "http:"].includes(target.protocol) || target.username || target.password) {
    throw new TypeError("Invalid publisher URL");
  }
  const transport = target.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(target, {
      method, agent: agent(target), signal,
      headers: { "Accept-Encoding": "gzip, deflate, br", "User-Agent": "F5News/1.0 (+https://f5.news)", ...headers },
    }, response => {
      const status = response.statusCode;
      resolve({
        status, ok: status >= 200 && status < 300,
        headers: { get: name => response.headers[name.toLowerCase()] ?? null },
        body: responseBody(response, method),
      });
    });
    request.on("error", reject);
    request.end();
  });
};
