"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ThemeToggle } from "@/components/ui";
import { GeistCopyButton } from "@/components/geist/controls";
import { VercelMark } from "@/components/geist/primitives";
import type { OpenApiOperation, OpenApiParam } from "@/lib/openapi";

type SpecDoc = {
  info: { title: string; version: string; description: string };
  paths: Record<string, Record<string, OpenApiOperation>>;
};

type EndpointItem = {
  id: string;
  method: string;
  path: string;
  op: OpenApiOperation;
  tag: string;
};

const METHOD_COLOR: Record<string, string> = {
  GET: "ok",
  POST: "warn",
  PATCH: "neutral",
  DELETE: "err",
};

export function DocsClient({
  spec,
  signedInEmail,
}: {
  spec: SpecDoc;
  signedInEmail: string | null;
}) {
  const endpoints = useMemo<EndpointItem[]>(() => {
    const list: EndpointItem[] = [];
    for (const [p, methods] of Object.entries(spec.paths)) {
      for (const [m, op] of Object.entries(methods)) {
        const method = m.toUpperCase();
        list.push({
          id: `${method} ${p}`,
          method,
          path: p,
          op,
          tag: op.tags?.[0] ?? "General",
        });
      }
    }
    return list;
  }, [spec]);

  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState(endpoints[0]?.id ?? "");
  const [snippetTab, setSnippetTab] = useState<"curl" | "ts" | "py">("curl");
  const [apiKey, setApiKey] = useState("");
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [bodyText, setBodyText] = useState("");
  const [running, setRunning] = useState(false);
  const [response, setResponse] = useState<{
    status: number;
    durationMs: number;
    headers: Record<string, string>;
    body: string;
  } | null>(null);

  const selected = useMemo(
    () => endpoints.find((e) => e.id === selectedId) ?? endpoints[0],
    [endpoints, selectedId]
  );

  function selectEndpoint(item: EndpointItem) {
    setSelectedId(item.id);
    setResponse(null);
    const defaults: Record<string, string> = {};
    for (const p of item.op.parameters ?? []) {
      if (p.example) defaults[p.name] = p.example;
    }
    setParamValues(defaults);
    const ex = item.op.requestBody?.content?.["application/json"]?.example;
    setBodyText(ex ? JSON.stringify(ex, null, 2) : "");
  }

  const grouped = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const map = new Map<string, EndpointItem[]>();
    for (const ep of endpoints) {
      if (
        q &&
        !ep.path.toLowerCase().includes(q) &&
        !ep.op.summary.toLowerCase().includes(q) &&
        !ep.tag.toLowerCase().includes(q)
      ) {
        continue;
      }
      const arr = map.get(ep.tag) ?? [];
      arr.push(ep);
      map.set(ep.tag, arr);
    }
    return [...map.entries()];
  }, [endpoints, filter]);

  const resolvedUrl = useMemo(() => {
    if (!selected) return "";
    let p = selected.path;
    const qs = new URLSearchParams();
    for (const param of selected.op.parameters ?? []) {
      const val = (paramValues[param.name] ?? "").trim();
      if (param.in === "path") {
        p = p.replace(`{${param.name}}`, encodeURIComponent(val || `{${param.name}}`));
      } else if (val) {
        qs.append(param.name, val);
      }
    }
    const queryStr = qs.toString();
    return queryStr ? `${p}?${queryStr}` : p;
  }, [selected, paramValues]);

  const [origin, setOrigin] = useState("https://your-host");
  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const codeSnippets = useMemo(() => {
    if (!selected) return { curl: "", ts: "", py: "" };
    const fullUrl = `${origin}${resolvedUrl}`;
    const hasAuth = selected.op["x-scope"] !== null;
    const keyVal = apiKey || "<YOUR_API_KEY>";
    const hasBody = Boolean(selected.op.requestBody && bodyText.trim() && selected.method !== "GET");

    const curlLines = [`curl -X ${selected.method} "${fullUrl}"`];
    if (hasAuth) curlLines.push(`  -H "Authorization: Bearer ${keyVal}"`);
    if (hasBody) {
      curlLines.push(`  -H "Content-Type: application/json"`);
      curlLines.push(`  -d '${bodyText.replace(/'/g, "'\\''")}'`);
    }

    const tsHeaders: string[] = [];
    if (hasAuth) tsHeaders.push(`    Authorization: "Bearer ${keyVal}",`);
    if (hasBody) tsHeaders.push(`    "Content-Type": "application/json",`);
    const ts = [
      `const res = await fetch("${fullUrl}", {`,
      `  method: "${selected.method}",`,
      ...(tsHeaders.length ? [`  headers: {\n${tsHeaders.join("\n")}\n  },`] : []),
      ...(hasBody ? [`  body: JSON.stringify(${bodyText.trim()}),`] : []),
      `});`,
      `const { data, meta, error } = await res.json();`,
    ].join("\n");

    const pyHeaders: string[] = [];
    if (hasAuth) pyHeaders.push(`    "Authorization": "Bearer ${keyVal}",`);
    if (hasBody) pyHeaders.push(`    "Content-Type": "application/json",`);
    const py = [
      `import requests`,
      ``,
      `res = requests.request(`,
      `    "${selected.method}",`,
      `    "${fullUrl}",`,
      ...(pyHeaders.length ? [`    headers={\n${pyHeaders.join("\n")}\n    },`] : []),
      ...(hasBody ? [`    json=${bodyText.trim()},`] : []),
      `    timeout=15,`,
      `)`,
      `print(res.status_code, res.json())`,
    ].join("\n");

    return { curl: curlLines.join(" \\\n"), ts, py };
  }, [selected, resolvedUrl, apiKey, bodyText, origin]);

  async function sendRequest() {
    if (!selected) return;
    setRunning(true);
    const t0 = performance.now();
    try {
      const headers: Record<string, string> = {};
      if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;
      if (selected.op.requestBody && bodyText.trim()) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetch(resolvedUrl, {
        method: selected.method,
        headers,
        body:
          selected.op.requestBody && bodyText.trim() && selected.method !== "GET"
            ? bodyText
            : undefined,
      });
      const text = await res.text();
      let formatted = text;
      try {
        formatted = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        /* keep raw CSV/NDJSON/text */
      }
      const pickedHeaders: Record<string, string> = {};
      for (const h of [
        "content-type",
        "x-request-id",
        "x-ratelimit-limit",
        "x-ratelimit-remaining",
        "x-ratelimit-reset",
        "x-export-rows",
      ]) {
        const v = res.headers.get(h);
        if (v) pickedHeaders[h] = v;
      }
      setResponse({
        status: res.status,
        durationMs: Math.round(performance.now() - t0),
        headers: pickedHeaders,
        body: formatted.slice(0, 60_000),
      });
    } catch (e) {
      setResponse({
        status: 0,
        durationMs: Math.round(performance.now() - t0),
        headers: {},
        body: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)]">
      <header className="v-header sticky top-0">
        <div className="v-header-inner">
          <div className="flex items-center gap-2.5">
            <Link href={signedInEmail ? "/dashboard" : "/"} className="flex items-center text-[var(--fg)] hover:no-underline">
              <VercelMark size={16} />
            </Link>
            <span className="text-[var(--line-strong)]">/</span>
            <Link href={signedInEmail ? "/dashboard" : "/"} className="text-[13.5px] font-semibold text-[var(--fg)] hover:no-underline">
              Copart
            </Link>
            <span className="text-[var(--line-strong)]">/</span>
            <span className="text-[13.5px] text-[var(--fg-muted)]">API Docs</span>
            <span className="badge neutral mono hidden sm:inline-flex">v{spec.info.version}</span>
          </div>
          <div className="spacer" />
          <div className="flex items-center gap-2">
            <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer" className="btn ghost sm hidden sm:inline-flex">
              OpenAPI
            </a>
            <a href="/api/graphql" target="_blank" rel="noreferrer" className="btn ghost sm hidden sm:inline-flex">
              GraphQL
            </a>
            <ThemeToggle />
            <Link href={signedInEmail ? "/dashboard" : "/"} className="btn primary sm">
              {signedInEmail ? "Dashboard" : "Sign in"}
            </Link>
          </div>
        </div>
      </header>
      <div className="mx-auto grid max-w-[1360px] grid-cols-1 md:grid-cols-[296px_minmax(0,1fr)]">
      <aside className="max-h-[40vh] overflow-y-auto border-b border-[var(--line)] bg-[var(--surface-1)] p-4 text-[var(--fg)] md:sticky md:top-[var(--header-h)] md:h-[calc(100vh-var(--header-h))] md:max-h-none md:border-r md:border-b-0">
        <div className="mb-3.5">
          <div className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--fg)]">
            REST &amp; Realtime Reference
          </div>
          <div className="mt-0.5 text-[11.5px] text-[var(--fg-faint)]">
            OpenAPI 3.1 · GraphQL · MCP · SSE
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            <Link href={signedInEmail ? "/api-keys" : "/"} className="btn sm">
              {signedInEmail ? "API Keys" : "Sign in"}
            </Link>
            <a
              href="/api/v1/postman.json"
              download="copart-api.postman_collection.json"
              className="btn sm"
            >
              Postman
            </a>
            <a
              href="/api/mcp"
              target="_blank"
              rel="noreferrer"
              className="btn ghost sm"
            >
              MCP
            </a>
            <a
              href="/api/metrics"
              target="_blank"
              rel="noreferrer"
              className="btn ghost sm"
            >
              Metrics
            </a>
          </div>
        </div>

        <input
          type="search"
          placeholder="Filter endpoints…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          style={{ width: "100%", marginBottom: 12 }}
        />

        {grouped.map(([tag, items]) => (
          <div key={tag} style={{ marginBottom: 14 }}>
            <div className="nav-group-label" style={{ paddingLeft: 0 }}>
              {tag}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {items.map((item) => {
                const active = selected?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectEndpoint(item)}
                    className="btn ghost sm"
                    style={{
                      justifyContent: "flex-start",
                      textAlign: "left",
                      gap: 8,
                      fontWeight: active ? 600 : 400,
                      borderColor: active ? "var(--accent)" : "transparent",
                    }}
                  >
                    <span
                      className={`badge ${METHOD_COLOR[item.method] ?? "neutral"}`}
                      style={{ minWidth: 52, textAlign: "center", fontSize: 10 }}
                    >
                      {item.method}
                    </span>
                    <span
                      className="mono"
                      style={{
                        fontSize: 11.5,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {item.path.replace(/^\/api\/v1/, "")}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </aside>

      <main className="min-w-0 max-w-[980px] p-4 sm:p-6 md:p-7">
        <div className="card" style={{ marginBottom: 18 }}>
          <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
            <div style={{ flex: 1, minWidth: 260 }}>
              <label htmlFor="docs-key">
                API Key (Bearer token — leave blank to use{" "}
                {signedInEmail ? `signed-in session: ${signedInEmail}` : "public endpoints only"})
              </label>
              <input
                id="docs-key"
                type="password"
                placeholder="cpk_live_..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                autoComplete="off"
                style={{ width: "100%" }}
              />
            </div>
            <div className="faint" style={{ fontSize: 12 }}>
              Also accepts <span className="mono">X-API-Key</span> header
            </div>
          </div>
        </div>

        {selected && (
          <div className="card">
            <div className="row" style={{ gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
              <span className={`badge ${METHOD_COLOR[selected.method] ?? "neutral"}`}>
                {selected.method}
              </span>
              <code className="mono" style={{ fontSize: 15, fontWeight: 600 }}>
                {selected.path}
              </code>
              <div className="spacer" />
              <span className="badge neutral">
                {selected.op["x-scope"] ? `scope: ${selected.op["x-scope"]}` : "public"}
              </span>
            </div>

            <p style={{ margin: "4px 0 8px", fontSize: 14 }}>{selected.op.summary}</p>
            {selected.op.description && (
              <p className="muted" style={{ margin: "0 0 14px", fontSize: 12.5 }}>
                {selected.op.description}
              </p>
            )}

            {(selected.op.parameters?.length ?? 0) > 0 && (
              <div style={{ marginTop: 14 }}>
                <div className="section-title" style={{ marginTop: 0 }}>
                  Parameters
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                    gap: 10,
                  }}
                >
                  {(selected.op.parameters as OpenApiParam[]).map((p) => (
                    <div key={`${p.in}-${p.name}`}>
                      <label htmlFor={`p-${p.name}`}>
                        <span className="mono">{p.name}</span>{" "}
                        <span className="faint">
                          ({p.in}
                          {p.required ? ", required" : ""})
                        </span>
                      </label>
                      <input
                        id={`p-${p.name}`}
                        type="text"
                        placeholder={p.description}
                        value={paramValues[p.name] ?? ""}
                        onChange={(e) =>
                          setParamValues((prev) => ({ ...prev, [p.name]: e.target.value }))
                        }
                        style={{ width: "100%" }}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {selected.op.requestBody && (
              <div style={{ marginTop: 14 }}>
                <div className="section-title" style={{ marginTop: 0 }}>
                  JSON Request Body
                </div>
                <textarea
                  rows={7}
                  className="mono"
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  style={{ width: "100%", fontSize: 12.5, padding: 10 }}
                />
              </div>
            )}

            <div className="row" style={{ gap: 10, marginTop: 16 }}>
              <button
                type="button"
                className="btn primary"
                disabled={running}
                onClick={sendRequest}
              >
                {running ? "Sending…" : `Send ${selected.method} request`}
              </button>
              <code className="mono muted" style={{ fontSize: 12 }}>
                {resolvedUrl}
              </code>
            </div>

            <div className="mt-5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center rounded-md border border-[var(--line-strong)] bg-[var(--bg)] p-0.5">
                  {(
                    [
                      ["curl", "cURL"],
                      ["ts", "TypeScript"],
                      ["py", "Python"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSnippetTab(id)}
                      className={`rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                        snippetTab === id
                          ? "bg-[var(--surface-2)] text-[var(--fg)]"
                          : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <GeistCopyButton
                  value={codeSnippets[snippetTab]}
                  label="Code snippet copied"
                />
              </div>
              <pre className="mono m-0 overflow-x-auto rounded-md border border-[var(--line-strong)] bg-[var(--bg)] p-3.5 text-[12px] leading-relaxed text-[var(--fg)]">
                {codeSnippets[snippetTab]}
              </pre>
            </div>

            {response && (
              <div style={{ marginTop: 16 }}>
                <div className="row" style={{ gap: 10, marginBottom: 8 }}>
                  <strong style={{ fontSize: 13 }}>Response</strong>
                  <span
                    className={`badge ${
                      response.status >= 200 && response.status < 300
                        ? "ok"
                        : response.status >= 400 && response.status < 500
                          ? "warn"
                          : "err"
                    }`}
                  >
                    HTTP {response.status || "ERR"}
                  </span>
                  <span className="muted mono" style={{ fontSize: 12 }}>
                    {response.durationMs} ms
                  </span>
                  {response.headers["x-ratelimit-remaining"] && (
                    <span className="faint mono" style={{ fontSize: 11.5 }}>
                      rate remaining: {response.headers["x-ratelimit-remaining"]}/
                      {response.headers["x-ratelimit-limit"]}
                    </span>
                  )}
                </div>
                <pre
                  className="mono"
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: 6,
                    overflowX: "auto",
                    maxHeight: 460,
                    fontSize: 12,
                    background: "var(--surface-2, rgba(128,128,128,0.08))",
                  }}
                >
                  {response.body}
                </pre>
              </div>
            )}
          </div>
        )}
      </main>
      </div>
    </div>
  );
}
