import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { FRODO_KEY, FRODO_SECRET, FRODO_USER_AGENT, rfc3986Encode } from "@douban-bridge/contracts/frodo";
import { DoubanAPI } from "../src/libs/api/douban";
import { withTestContext } from "./context";

test("DoubanAPI signs GET requests on frodo.douban.com and uses Frodo User-Agent", async () => {
  await withTestContext(async () => {
    const captured: Request[] = [];
    const client = new DoubanAPI();
    // Override axios fetch adapter target via defaults.env.fetch
    (client as unknown as { axios: { defaults: { env: { fetch: typeof fetch } } } }).axios.defaults.env = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        captured.push(req);
        return Response.json({
          subject_collection_items: [{ id: 1292052, type: "movie", title: "肖申克的救赎", year: "1994" }],
          total: 1,
        });
      },
    };

    const res = await client.getSubjectCollectionItems("movie_top250", 0);
    assert.equal(res.total, 1);
    assert.equal(captured.length, 1);

    const req = captured[0];
    const url = new URL(req.url);
    assert.equal(url.hostname, "frodo.douban.com");
    assert.equal(url.pathname, "/api/v2/subject_collection/movie_top250/items");
    assert.equal(url.searchParams.get("apikey"), FRODO_KEY);
    assert.equal(url.searchParams.get("alt"), "json");
    assert.equal(url.searchParams.get("apiKey"), null);
    assert.ok(url.searchParams.get("udid")?.match(/^[0-9a-f]{32}$/));
    assert.equal(url.searchParams.get("douban_udid"), url.searchParams.get("udid"));

    const ts = url.searchParams.get("_ts");
    const sig = url.searchParams.get("_sig");
    assert.ok(ts && sig);
    const expectedSig = createHmac("sha1", FRODO_SECRET)
      .update(`GET&${rfc3986Encode(url.pathname)}&${ts}`)
      .digest("base64");
    assert.equal(sig, expectedSig);
    assert.equal(req.headers.get("user-agent"), FRODO_USER_AGENT);
    assert.equal(req.headers.get("referer"), null);
  });
});

test("DoubanAPI signs POST requests on api.douban.com in form body", async () => {
  await withTestContext(async () => {
    let capturedReq: Request | undefined;
    let capturedBody = "";
    const client = new DoubanAPI();
    (client as unknown as { axios: { defaults: { env: { fetch: typeof fetch } } } }).axios.defaults.env = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        capturedReq = req;
        capturedBody = await req.clone().text();
        return Response.json({ id: "https://api.douban.com/movie/1292052" });
      },
    };

    const id = await client.getIdByImdbId("tt0111161");
    assert.equal(id, 1292052);
    assert.ok(capturedReq);
    assert.match(capturedReq.headers.get("content-type") ?? "", /application\/x-www-form-urlencoded/);

    const form = new URLSearchParams(capturedBody);
    assert.equal(form.get("apikey"), FRODO_KEY);
    assert.equal(form.get("alt"), "json");
    const ts = form.get("_ts");
    const sig = form.get("_sig");
    assert.ok(ts && sig);
    const expectedSig = createHmac("sha1", FRODO_SECRET)
      .update(`POST&${rfc3986Encode("/v2/movie/imdb/tt0111161")}&${ts}`)
      .digest("base64");
    assert.equal(sig, expectedSig);
  });
});
