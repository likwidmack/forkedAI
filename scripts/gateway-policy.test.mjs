import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertGatewayAuthForBind,
  effectiveBindAddress,
  gatewayAuthSnippetHasBasicAuth,
  isLoopbackBind,
  parseDotenv
} from "./gateway-policy.mjs";

describe("gateway bind policy", () => {
  it("treats loopback addresses as local", () => {
    assert.equal(isLoopbackBind("127.0.0.1"), true);
    assert.equal(isLoopbackBind("localhost"), true);
    assert.equal(isLoopbackBind("::1"), true);
    assert.equal(isLoopbackBind("0.0.0.0"), false);
    assert.equal(isLoopbackBind("192.168.1.10"), false);
  });

  it("detects basic_auth and the deprecated basicauth spelling", () => {
    assert.equal(gatewayAuthSnippetHasBasicAuth("(gateway_auth) {\n}\n"), false);
    assert.equal(gatewayAuthSnippetHasBasicAuth("(gateway_auth) {\n\tbasicauth bcrypt {\n\t\tuser hash\n\t}\n}\n"), true);
    assert.equal(gatewayAuthSnippetHasBasicAuth("(gateway_auth) {\n\tbasic_auth bcrypt {\n\t\tuser hash\n\t}\n}\n"), true);
    assert.equal(gatewayAuthSnippetHasBasicAuth("(gateway_auth) {\r\n\tbasic_auth {\r\n\t\tuser hash\r\n\t}\r\n}\r\n"), true);
  });

  it("accepts a path-scoped basic_auth (known limit: operators must not scope it)", () => {
    // The check only looks for a basic_auth directive; it cannot tell that
    // `/admin/*` leaves the rest of the gateway open. Never scope this snippet.
    assert.equal(gatewayAuthSnippetHasBasicAuth("(gateway_auth) {\n\tbasic_auth /admin/* {\n\t\tuser hash\n\t}\n}\n"), true);
  });

  it("ignores basic_auth mentioned only in comments", () => {
    assert.equal(gatewayAuthSnippetHasBasicAuth("# TODO basicauth\n(gateway_auth) {\n}\n"), false);
    assert.equal(gatewayAuthSnippetHasBasicAuth("(gateway_auth) {\n\t# basic_auth bcrypt {\n\t#\tuser hash\n\t# }\n}\n"), false);
    assert.equal(gatewayAuthSnippetHasBasicAuth("(gateway_auth) { # basic_auth later\n}\n"), false);
  });

  it("rejects a basic_auth block with no credentials", () => {
    assert.equal(gatewayAuthSnippetHasBasicAuth("(gateway_auth) {\n\tbasic_auth bcrypt {\n\t}\n}\n"), false);
  });

  it("requires basic_auth when bind is not loopback", () => {
    assert.doesNotThrow(() => assertGatewayAuthForBind({ bindAddress: "127.0.0.1", authSnippetText: "(gateway_auth) {\n}\n" }));
    assert.throws(
      () => assertGatewayAuthForBind({ bindAddress: "0.0.0.0", authSnippetText: "(gateway_auth) {\n}\n" }),
      /basic_auth/
    );
    assert.throws(
      () => assertGatewayAuthForBind({ bindAddress: "0.0.0.0", authSnippetText: "# basicauth\n(gateway_auth) {\n}\n" }),
      /basic_auth/
    );
    assert.doesNotThrow(() =>
      assertGatewayAuthForBind({
        bindAddress: "0.0.0.0",
        authSnippetText: "(gateway_auth) {\n\tbasic_auth bcrypt {\n\t\top hash\n\t}\n}\n"
      })
    );
  });
});

describe("compose .env bind resolution", () => {
  it("parses the dotenv subset Compose reads", () => {
    const parsed = parseDotenv(
      "# comment\nGAIC_BIND_ADDRESS=0.0.0.0 # all interfaces\nexport A=1\nB=\"x # y\"\nC='z'\nbad line\n\nD=\n"
    );
    assert.deepEqual(parsed, { GAIC_BIND_ADDRESS: "0.0.0.0", A: "1", B: "x # y", C: "z", D: "" });
  });

  it("falls back to .env when the process environment lacks the key", () => {
    assert.equal(effectiveBindAddress({}, { GAIC_BIND_ADDRESS: "0.0.0.0" }), "0.0.0.0");
  });

  it("lets the process environment win, even when empty", () => {
    assert.equal(effectiveBindAddress({ GAIC_BIND_ADDRESS: "192.168.1.5" }, { GAIC_BIND_ADDRESS: "0.0.0.0" }), "192.168.1.5");
    assert.equal(effectiveBindAddress({ GAIC_BIND_ADDRESS: "" }, { GAIC_BIND_ADDRESS: "0.0.0.0" }), "127.0.0.1");
  });

  it("defaults to loopback when neither source sets it", () => {
    assert.equal(effectiveBindAddress({}, {}), "127.0.0.1");
    assert.equal(effectiveBindAddress({}, { GAIC_BIND_ADDRESS: "" }), "127.0.0.1");
  });
});
