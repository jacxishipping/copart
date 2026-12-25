import test from "node:test";
import assert from "node:assert/strict";
import {
  validateProxyUrl,
  maskProxyUrl,
  validateDelayBounds,
} from "../src/lib/proxy-utils.ts";

test("validateProxyUrl accepts http/https/socks5 and rejects invalid or metadata URLs", () => {
  assert.equal(validateProxyUrl("http://user:pass@proxy.example.com:8080").ok, true);
  assert.equal(validateProxyUrl("socks5://1.2.3.4:1080").ok, true);
  assert.equal(validateProxyUrl("ftp://proxy.example.com:21").ok, false);
  assert.equal(validateProxyUrl("http://169.254.169.254:80").ok, false);
});

test("maskProxyUrl hides credentials", () => {
  assert.equal(
    maskProxyUrl("http://alice:supersecret@proxy.example.com:8080"),
    "http://***@proxy.example.com:8080"
  );
  assert.equal(
    maskProxyUrl("socks5://proxy.example.com:1080"),
    "socks5://proxy.example.com:1080"
  );
});

test("validateDelayBounds rejects max < min and accepts valid bounds", () => {
  assert.equal(validateDelayBounds(5, 4).ok, false);
  assert.equal(validateDelayBounds(2, 5).ok, true);
  assert.equal(validateDelayBounds(3, 3).ok, true);
});
