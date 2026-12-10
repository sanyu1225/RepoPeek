import assert from "node:assert/strict";
import { test } from "node:test";
import { createRepositoryReader, fetchRepository, readWebSources } from "../src/lib/github";
import { ScanError } from "../src/lib/scan-message";

const sha = "a".repeat(40);
const repo = "fixture/ordinary";
const api = `https://api.github.com/repos/${repo}`;
const raw = `https://raw.githubusercontent.com/${repo}/${sha}`;
const expectedPaths = [
  "package.json",
  ".vscode/tasks.json",
  ".vscode/settings.json",
  ".devcontainer/devcontainer.json",
  ".devcontainer.json",
];

function hasErrorKey(key: string) {
  return (error: unknown) => error instanceof ScanError && error.localized.key === key;
}

function assertPinnedPaths(requests: string[], first: string) {
  assert.equal(requests[0], first);
  assert.deepEqual(new Set(requests.slice(1)), new Set(expectedPaths.map(path => `${raw}/${path}`)));
  assert.equal(requests.length, expectedPaths.length + 1);
}

test("a bare repository scans the default branch and pins all file requests", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push(url);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    if (url === `${api}/commits?per_page=1`) return Response.json([{ sha }]);
    if (url === `${raw}/package.json`) return new Response("{}");
    return new Response(null, { status: 404 });
  });

  const report = await fetchRepository(repo);

  assert.equal(report.name, repo);
  assert.equal(report.sha, sha);
  assert.deepEqual(report.files["package.json"], { status: "read", text: "{}" });
  assert.deepEqual(report.files[".vscode/tasks.json"], { status: "missing" });
  assertPinnedPaths(requests, `${api}/commits?per_page=1`);
});

test("a slash-containing branch is resolved by its full name", async (t) => {
  const requests: string[] = [];
  const branch = "feature/docs";
  const endpoint = `${api}/branches/${encodeURIComponent(branch)}`;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    if (url === endpoint) return Response.json({ name: branch, commit: { sha } });
    return new Response(null, { status: 404 });
  });

  assert.equal((await fetchRepository(`https://github.com/${repo}/tree/feature/docs?plain=1`)).sha, sha);
  assertPinnedPaths(requests, endpoint);
});

test("a full SHA URL resolves that exact commit", async (t) => {
  const requests: string[] = [];
  const endpoint = `${api}/commits/${sha}`;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    if (url === endpoint) return Response.json({ sha });
    return new Response(null, { status: 404 });
  });

  assert.equal((await fetchRepository(`https://github.com/${repo}/commit/${sha}#diff-sample`)).sha, sha);
  assertPinnedPaths(requests, endpoint);
});

test("a missing branch fails without falling back to default or reading any files", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return new Response(null, { status: 404 });
  });

  await assert.rejects(fetchRepository(`https://github.com/${repo}/tree/unfinished`), hasErrorKey("refNotFound"));
  assert.deepEqual(requests, [`${api}/branches/unfinished`]);
});

test("an unexpected commit SHA is rejected before any source file requests", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return Response.json({ sha: "b".repeat(40) });
  });

  await assert.rejects(fetchRepository(`https://github.com/${repo}/commit/${sha}`), hasErrorKey("invalidCommit"));
  assert.deepEqual(requests, [`${api}/commits/${sha}`]);
});

test("unsupported URL shapes are rejected without fetching", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response());
  for (const input of [
    `https://example.org/${repo}/tree/main`,
    `https://github.com/${repo}/commit/aaaa`,
    `https://github.com/${repo}/tree/%2e%2e`,
    `https://github.com/${repo}/tree/main%2f%2fdocs`,
  ]) {
    await assert.rejects(fetchRepository(input), hasErrorKey("invalidRepository"));
  }

  assert.equal(request.mock.callCount(), 0);
});

for (const host of ["gitlab.com", "bitbucket.org", "gitee.com"] as const) {
  test(host + " resolves the default revision and pins every source read", async t => {
    const name = host === "gitlab.com" ? "example/group/project" : "example/project";
    const base = host === "gitlab.com" ? "https://gitlab.com/api/v4/projects/" + encodeURIComponent(name) :
      host === "bitbucket.org" ? "https://api.bitbucket.org/2.0/repositories/" + name :
      "https://gitee.com/api/v5/repos/" + name;
    const paths: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      assert.equal(init.redirect, "error");
      if (url === base + "?fields=mainbranch.name") return Response.json({ mainbranch: { name: "release" } });
      if (url === base + "/refs/branches/release?fields=target.hash") return Response.json({ target: { hash: sha } });
      if (url === base + "/repository/commits?per_page=1") return Response.json([{ id: sha }]);
      if (url === base + "/commits?per_page=1") return Response.json([{ sha }]);
      paths.push(url);
      return new Response(null, { status: 404 });
    });
    const result = await fetchRepository("https://" + host + "/" + name);
    assert.equal(result.host, host);
    assert.deepEqual(paths, expectedPaths.map(path => host === "gitlab.com"
      ? base + "/repository/files/" + encodeURIComponent(path) + "/raw?ref=" + sha
      : host === "gitee.com" ? base + "/raw/" + path + "?ref=" + sha : base + "/src/" + sha + "/" + path));
  });
}

test("web discovery uses the pinned tree and permits a saved bundle larger than a config file", async (t) => {
  const calls: string[] = [];
  const bundle = "assets/test.js.download";
  const bundleText = " ".repeat(300 * 1024) + "void 0;";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push(url);
    assert.equal(init.redirect, "error");
    if (url === `${api}/git/trees/${sha}?recursive=1`) {
      return Response.json({ truncated: false, tree: [
        { path: bundle, type: "blob", mode: "100644", size: bundleText.length },
        { path: "large.js", type: "blob", mode: "100644", size: 2 * 1024 * 1024 },
        { path: "link.js", type: "blob", mode: "120000", size: 8 },
      ] });
    }
    if (url === `${raw}/${bundle}`) return new Response(bundleText);
    assert.fail(`Unexpected request: ${url}`);
  });

  const result = await readWebSources({ host: "github.com", name: repo, sha });
  assert.equal(result.status, "read");
  assert.deepEqual(await result.read(bundle), { status: "read", text: bundleText });
  assert.deepEqual(await result.read("link.js"), { status: "unavailable", reason: { key: "webFileUnsupported" } });
  assert.deepEqual(await result.read("large.js"), { status: "unavailable", reason: { key: "sizeLimit", values: { kilobytes: 1024 } } });
  assert.deepEqual(await result.read("../outside.js"), { status: "missing" });
  assert.deepEqual(calls, [`${api}/git/trees/${sha}?recursive=1`, `${raw}/${bundle}`]);
});

test("recovers a truncated tree through pinned subtree hashes and reuses identical subtree responses", async (t) => {
  const child = "b".repeat(40);
  const grandchild = "c".repeat(40);
  const calls: string[] = [];
  const document = { type: "blob", mode: "100644", size: 12 };
  const directory = { type: "tree", mode: "040000", url: "https://fixture.invalid/untrusted" };
  const trees = new Map([
    [`${sha}?recursive=1`, { truncated: true, tree: [{ ...document, path: "index.html" }] }],
    [sha, { truncated: false, tree: [
      { ...directory, path: "docs", sha: child }, { ...directory, path: "mirror", sha: child },
      { ...document, path: "index.html" },
    ] }],
    [child, { truncated: false, tree: [
      { ...directory, path: "nested", sha: grandchild }, { ...document, path: "intro.html" },
    ] }],
    [grandchild, { truncated: false, tree: [{ ...document, path: "last.html" }] }],
  ]);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push(url);
    assert.equal(init.redirect, "error");
    if (url === `${raw}/mirror/nested/last.html`) return new Response("<p>Example</p>");
    const prefix = `${api}/git/trees/`;
    assert.ok(url.startsWith(prefix));
    const tree = trees.get(url.slice(prefix.length));
    assert.ok(tree);
    return Response.json(tree);
  });

  const inventory = await readWebSources({ host: "github.com", name: repo, sha });
  assert.equal(inventory.status, "read");
  assert.equal(inventory.truncated, false);
  assert.ok(inventory.paths.includes("docs/nested/last.html"));
  assert.ok(inventory.paths.includes("mirror/intro.html"));
  assert.deepEqual(await inventory.read("mirror/nested/last.html"), { status: "read", text: "<p>Example</p>" });
  assert.deepEqual(calls, [`${api}/git/trees/${sha}?recursive=1`, `${api}/git/trees/${sha}`,
    `${api}/git/trees/${child}`, `${api}/git/trees/${grandchild}`, `${raw}/mirror/nested/last.html`]);
});

test("falls back when recursive inventory exceeds the response limit", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === `${api}/git/trees/${sha}?recursive=1`) {
      return new Response(null, { headers: { "content-length": String(4 * 1024 * 1024 + 1) } });
    }
    assert.equal(url, `${api}/git/trees/${sha}`);
    return Response.json({ truncated: false, tree: [{ path: "index.html", type: "blob", mode: "100644", size: 5 }] });
  });

  const inventory = await readWebSources({ host: "github.com", name: repo, sha });
  assert.equal(inventory.status, "read");
  assert.equal(inventory.truncated, false);
  assert.deepEqual(inventory.paths, ["index.html"]);
});

test("marks incomplete subtrees while preserving files from the truncated recursive result", async (t) => {
  const child = "b".repeat(40);
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === `${api}/git/trees/${sha}?recursive=1`) {
      return Response.json({ truncated: true, tree: [{ path: "docs/visible.js", type: "blob", mode: "100644", size: 2 }] });
    }
    if (url === `${api}/git/trees/${sha}`) {
      return Response.json({ truncated: false, tree: [{ path: "docs", type: "tree", mode: "040000", sha: child }] });
    }
    assert.equal(url, `${api}/git/trees/${child}`);
    return new Response(null, { status: 429 });
  });

  const inventory = await readWebSources({ host: "github.com", name: repo, sha });
  assert.equal(inventory.status, "read");
  assert.equal(inventory.truncated, true);
  assert.ok(inventory.paths.includes("docs/visible.js"));
  assert.deepEqual(await inventory.read("docs/unlisted.js"), { status: "unavailable", reason: { key: "webTreeTruncated" } });
});

test("bounds fallback subtree requests and preserves incomplete coverage", async (t) => {
  let started = 0;
  let running = 0;
  let peak = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === `${api}/git/trees/${sha}?recursive=1`) {
      return Response.json({ truncated: true, tree: [] });
    }
    if (url === `${api}/git/trees/${sha}`) {
      return Response.json({ truncated: false, tree: Array.from({ length: 80 }, (_, index) => ({
        path: `docs-${index}`, type: "tree", mode: "040000", sha: index.toString(16).padStart(40, "0"),
      })) });
    }
    started++;
    peak = Math.max(peak, ++running);
    await Promise.resolve();
    running--;
    return Response.json({ truncated: false, tree: [] });
  });

  const inventory = await readWebSources({ host: "github.com", name: repo, sha });
  assert.equal(inventory.status, "read");
  assert.equal(inventory.truncated, true);
  assert.equal(started, 47);
  assert.equal(peak, 4);
});

test("shares pinned file reads across consumers while enforcing their byte limits", async (t) => {
  const text = "臺".repeat(100 * 1024);
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, `${raw}/bundle.js`);
    return new Response(text);
  });
  const read = createRepositoryReader({ host: "github.com", name: repo, sha });
  const [launch, web] = await Promise.all([read("bundle.js"), read("bundle.js", 1024 * 1024)]);
  assert.deepEqual(launch, { status: "unavailable", reason: { key: "sizeLimit", values: { kilobytes: 256 } } });
  assert.deepEqual(web, { status: "read", text });
  assert.deepEqual(await read("bundle.js", 1024 * 1024), web);
  assert.equal(fetch.mock.callCount(), 1);
});

test("cancelling discovery aborts its outstanding fallback request", async (t) => {
  const controller = new AbortController();
  const calls: string[] = [];
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push(url);
    if (url === `${api}/git/trees/${sha}?recursive=1`) return Response.json({ truncated: true, tree: [] });
    assert.equal(url, `${api}/git/trees/${sha}`);
    start();
    return new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  });

  const result = readWebSources({ host: "github.com", name: repo, sha }, { signal: controller.signal });
  await started;
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.deepEqual(calls, [`${api}/git/trees/${sha}?recursive=1`, `${api}/git/trees/${sha}`]);
});
