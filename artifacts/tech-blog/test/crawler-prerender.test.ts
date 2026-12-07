import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import express from "express";
import type { AddressInfo } from "node:net";

// This suite boots the REAL production server (`dist/server.mjs`) — the same
// crawler-aware Express app that runs in production — and asserts that search
// engines receive prerendered HTML while normal browsers get the SPA shell.
//
// It exists because the homepage `/` route was once silently shadowed by the
// `sirv` static middleware, so crawlers got an empty `<div id="root"></div>`
// shell instead of real content. Nothing tested the production server's crawler
// behaviour (typecheck doesn't run it, and the dev workflow serves via Vite,
// not `server.ts`), so the regression was invisible for a long time. These
// tests fail loudly the moment any prerendered route serves the bare shell to a
// crawler again.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const techBlogDir = path.resolve(__dirname, "..");

/** Old username recorded in the rename history — the API 301s it to AUTHOR. */
const RENAMED_OLD_USERNAME = "old-matt";

const GOOGLEBOT_UA =
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const AHREFSBOT_UA =
  "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)";
const AHREFS_SITE_AUDIT_UA =
  "Mozilla/5.0 (compatible; AhrefsSiteAudit/6.1; +http://ahrefs.com/robot/site-audit)";
const UNKNOWN_CRAWLER_UA =
  "Mozilla/5.0 (compatible; ExampleAuditCrawler/1.0; +https://example.com/bot)";
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const SITE_URL = "https://test.mapletechie.example";

/** Reserve a free localhost port by briefly binding to :0. */
function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv: Server = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

// --- Fixture data the mock API returns to the prerender server ---------------

const FEATURED_POST = {
  slug: "the-future-of-ai",
  title: "The Future of AI",
  coverImage: "/covers/ai-future.webp",
};

const ARTICLE = {
  relatedPosts: [{ slug: "ai-coverage", title: "AI coverage" }],
  id: 1,
  slug: "the-future-of-ai",
  title: "The Future of AI",
  excerpt: "Where machine learning is headed next.",
  content: "<p>Large language models are reshaping how we build software.</p>",
  coverImage: "/covers/ai-future.webp",
  ogImage: "/covers/ai-future-og.jpg",
  category: "AI",
  tags: ["ai", "machine-learning"],
  publishedAt: "2026-01-15T12:00:00.000Z",
  updatedAt: "2026-01-16T12:00:00.000Z",
  author: "Matthew Mbaka",
  authorId: 7,
  authorUsername: "matthew",
  seriesId: 5,
  topicCluster: {
    id: 9,
    name: "Artificial Intelligence",
    slug: "artificial-intelligence",
    introduction: "Reporting and analysis about AI.",
    role: "pillar",
  },
  seoTitle: null,
  seoDescription: null,
};

const UPDATED_ARTICLE = {
  ...ARTICLE,
  id: 5,
  slug: "updated-ai-report",
  contentModifiedAt: "2026-09-10T12:00:00.000Z",
  updateNote: "PRIVATE REVIEW NOTE MUST NOT APPEAR",
};

/** Article whose content contains social-embed placeholders (as saved by the
 *  editor / API sanitizer). Used to verify crawler-facing VideoObject JSON-LD
 *  and tweet blockquote markup. */
const EMBED_ARTICLE = {
  ...ARTICLE,
  id: 2,
  slug: "gadget-video-review",
  title: "Gadget Video Review",
  excerpt: "A hands-on video review.",
  content:
    `<p>Watch the review:</p>` +
    `<div data-provider="youtube" data-url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" data-social-embed="" class="social-embed"><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ" target="_blank" rel="noopener noreferrer">https://www.youtube.com/watch?v=dQw4w9WgXcQ</a></div>` +
    `<p>Reaction:</p>` +
    `<div data-provider="twitter" data-url="https://x.com/mapletechie/status/1234567890123" data-social-embed="" class="social-embed"><a href="https://x.com/mapletechie/status/1234567890123" target="_blank" rel="noopener noreferrer">https://x.com/mapletechie/status/1234567890123</a></div>` +
    `<div data-provider="instagram" data-url="https://www.instagram.com/p/Cxyz_ABC123/" data-social-embed="" class="social-embed"><a href="https://www.instagram.com/p/Cxyz_ABC123/" target="_blank" rel="noopener noreferrer">https://www.instagram.com/p/Cxyz_ABC123/</a></div>`,
};

/** Article with a headline long enough that "<title> | Mapletechie" would
 *  blow past the ~65-char budget search engines display. */
const LONG_TITLE_ARTICLE = {
  ...ARTICLE,
  id: 3,
  slug: "canadian-submarine-sinks-us-warship",
  title: "Canada's Submarine Sank a U.S. Warship. Here Is What Actually Happened.",
};

/** Article whose editor content contains an image saved WITHOUT an alt
 *  attribute (legacy content) — the prerenderer must backfill alt="". */
const NO_ALT_IMG_ARTICLE = {
  ...ARTICLE,
  id: 4,
  slug: "photo-essay-no-alt",
  title: "Photo Essay",
  content:
    '<p>Look at this:</p><img src="/uploads/lake.jpg" width="800" height="600">' +
    '<img src="/uploads/canoe.jpg" alt="A red canoe">',
};

const CATEGORY = {
  id: 2,
  slug: "ai",
  name: "AI & Machine Learning",
  description: "All things artificial intelligence.",
};

const TOPIC = {
  id: 9,
  name: "Artificial Intelligence",
  slug: "artificial-intelligence",
  introduction: "Reporting and analysis about AI.",
  isPublic: true,
};

const POST_LIST = [
  {
    slug: "the-future-of-ai",
    title: "The Future of AI",
    excerpt: "Where machine learning is headed next.",
    publishedAt: "2026-01-15T12:00:00.000Z",
    author: "Matthew Mbaka",
    category: "AI",
  },
];

const TOPIC_POSTS = [
  {
    ...POST_LIST[0],
    id: 1,
    clusterRole: "pillar",
  },
  {
    ...POST_LIST[0],
    id: 2,
    slug: "ai-supporting-older",
    title: "An Earlier Supporting Story",
    publishedAt: "2026-02-01T12:00:00.000Z",
    clusterRole: "supporting",
  },
  {
    ...POST_LIST[0],
    id: 3,
    slug: "ai-supporting-newer",
    title: "The Newest Supporting Story",
    publishedAt: "2026-03-01T12:00:00.000Z",
    clusterRole: "supporting",
  },
];

const AUTHOR = {
  id: 7,
  username: "matthew",
  displayName: "Matthew Mbaka",
  bio: "Founding editor of Mapletechie, covering AI and Canadian tech.",
  // Structured profile fields (drive the Person JSON-LD).
  alternateName: "Matthew Mbaka Ogbu",
  jobTitle: "Founder & Editor, Mapletechie",
  locationCity: "Thunder Bay",
  locationRegion: "ON",
  locationCountry: "CA",
  education: ["Abia State University", "Lakehead University"],
  knowsAbout: ["Technology Journalism", "Road Safety"],
  organizations: [
    { name: "Mapletechie", url: "https://www.mapletechie.com" },
    { name: "TownZest", url: "https://townzest.ca" },
  ],
  memberships: [
    { name: "Canadian Youth Road Safety Council", parentOrganization: "Parachute" },
  ],
  profileLinks: [
    { label: "TownZest", url: "https://townzest.ca" },
    { label: "Canadian Youth Road Safety Council", url: "https://example.com/council" },
  ],
};

/** An author with no structured profile fields — must get no Person JSON-LD. */
const PLAIN_AUTHOR = {
  id: 8,
  username: "plainjane",
  displayName: "Jane Plain",
  bio: null,
};

// Author with only a bio filled in — a bio alone is enough to emit Person
// JSON-LD (description), even with no other structured profile fields.
const BIO_ONLY_AUTHOR = {
  id: 9,
  username: "bioonly",
  displayName: "Bio Only",
  bio: "Writes about gadgets.",
};

const TAG = "ai";
const THIN_TAG = "mississauga";
const ENCODED_TAG = "120 hz";

const SERIES = {
  id: 5,
  slug: "ai-revolution",
  title: "The AI Revolution",
  description: "A multi-part deep dive into the AI boom.",
  coverImage: "/covers/ai-future.webp",
};

const JOB = {
  slug: "senior-editor",
  title: "Senior Editor",
  location: "Toronto, ON",
  type: "Full-time",
  employmentType: "FULL_TIME",
  compensation: "$90k–$120k",
  summary: "Lead our editorial coverage.",
  description:
    "<p>We're looking for a senior editor to lead coverage of AI and gadgets.</p>",
  createdAt: "2026-01-10T12:00:00.000Z",
};

/** Build a tiny stand-in for the API server the prerenderer fetches from. */
function startMockApi(
  opts: {
    maintenance?: boolean;
    resourceFailure?: boolean;
    emptyTopics?: boolean;
    topicPostCount?: number;
    articleTopicContext?: boolean;
    postCount?: number;
  } = {},
): Promise<{
  server: ReturnType<typeof express>;
  close: () => Promise<void>;
  port: number;
  setMaintenance: (on: boolean) => void;
  setPostsMode: (
    mode:
      | "populated"
      | "empty"
      | "server-error"
      | "timeout"
      | "malformed"
      | "invalid-structure",
  ) => void;
  getFeaturedHits: () => number;
}> {
  const api = express();
  // Mutable so the recovery suite can flip maintenance off mid-test.
  let maintenance = opts.maintenance ?? false;
  let featuredHits = 0;
  let postsMode:
    | "populated"
    | "empty"
    | "server-error"
    | "timeout"
    | "malformed"
    | "invalid-structure" = "populated";

  api.get("/api/settings/status", (_req, res) => {
    res.json({
      maintenance,
      message: maintenance ? "Upgrading our servers — back shortly." : null,
      eta: maintenance ? "2026-06-23T18:00:00.000Z" : null,
    });
  });
  api.get("/api/posts/featured", (_req, res) => {
    featuredHits += 1;
    res.json([FEATURED_POST]);
  });
  api.get("/api/posts/slug/:slug", (req, res) => {
    if (opts.resourceFailure) return res.status(503).json({ error: "temporary" });
    if (req.params.slug === ARTICLE.slug) {
      return res.json(opts.articleTopicContext === false
        ? { ...ARTICLE, topicCluster: null }
        : ARTICLE);
    }
    if (req.params.slug === UPDATED_ARTICLE.slug) return res.json(UPDATED_ARTICLE);
    if (req.params.slug === EMBED_ARTICLE.slug) return res.json(EMBED_ARTICLE);
    if (req.params.slug === LONG_TITLE_ARTICLE.slug) return res.json(LONG_TITLE_ARTICLE);
    if (req.params.slug === NO_ALT_IMG_ARTICLE.slug) return res.json(NO_ALT_IMG_ARTICLE);
    res.status(404).json({ error: "not found" });
  });
  api.get("/api/categories", (_req, res) => {
    if (opts.resourceFailure) return res.status(503).json({ error: "temporary" });
    res.json([CATEGORY]);
  });
  api.get("/api/posts", (req, res) => {
    if (postsMode === "empty") return res.json([]);
    if (postsMode === "server-error") {
      return res.status(500).json({ error: "temporary" });
    }
    if (postsMode === "timeout") {
      setTimeout(() => {
        if (!res.destroyed) res.json(POST_LIST);
      }, 4500);
      return;
    }
    if (postsMode === "malformed") {
      return res.type("application/json").send("{malformed json");
    }
    if (postsMode === "invalid-structure") {
      return res.json([{ slug: "missing-title" }]);
    }
    const source = opts.postCount && opts.postCount > 1
      ? Array.from({ length: opts.postCount }, (_, index) => ({
          ...POST_LIST[0],
          slug: `archive-story-${index + 1}`,
          title: `Archive Story ${index + 1}`,
        }))
      : POST_LIST;
    const limit = Math.max(1, Number(req.query.limit) || source.length);
    const offset = Math.max(0, Number(req.query.offset) || 0);
    res.json(source.slice(offset, offset + limit));
  });
  api.get("/api/authors/by-username/:username", (req, res) => {
    if (opts.resourceFailure) return res.status(503).json({ error: "temporary" });
    if (req.params.username === AUTHOR.username) return res.json(AUTHOR);
    if (req.params.username === PLAIN_AUTHOR.username) return res.json(PLAIN_AUTHOR);
    if (req.params.username === BIO_ONLY_AUTHOR.username) return res.json(BIO_ONLY_AUTHOR);
    // Mirrors the real API's rename behaviour: an old username 301s to the
    // current record's endpoint.
    if (req.params.username === RENAMED_OLD_USERNAME) {
      return res.redirect(
        301,
        `/api/authors/by-username/${encodeURIComponent(AUTHOR.username)}`,
      );
    }
    res.status(404).json({ error: "not found" });
  });
  api.get("/api/authors/:id/posts", (req, res) => {
    if (Number(req.params.id) === AUTHOR.id) return res.json(POST_LIST);
    res.json([]);
  });
  api.get("/api/authors/:id", (req, res) => {
    if (Number(req.params.id) === AUTHOR.id) return res.json(AUTHOR);
    res.status(404).json({ error: "not found" });
  });
  api.get("/api/tags/:tag/posts", (req, res) => {
    if (opts.resourceFailure) return res.status(503).json({ error: "temporary" });
    if (req.params.tag === TAG || req.params.tag === ENCODED_TAG) {
      return res.json(TOPIC_POSTS);
    }
    if (req.params.tag === THIN_TAG) return res.json([POST_LIST[0]]);
    res.json([]);
  });
  api.get("/api/series", (_req, res) => {
    if (opts.resourceFailure) return res.status(503).json({ error: "temporary" });
    res.json([SERIES]);
  });
  api.get("/api/series/:slug", (req, res) => {
    if (opts.resourceFailure) return res.status(503).json({ error: "temporary" });
    if (req.params.slug === SERIES.slug) {
      return res.json({ series: SERIES, posts: POST_LIST });
    }
    res.status(404).json({ error: "not found" });
  });
  api.get("/api/topics/:slug", (req, res) => {
    if (opts.resourceFailure) return res.status(503).json({ error: "temporary" });
    if (req.params.slug === TOPIC.slug) {
      const posts = TOPIC_POSTS.slice(0, opts.topicPostCount ?? TOPIC_POSTS.length);
      if (posts.length < 3) return res.status(404).json({ error: "not found" });
      return res.json({ cluster: TOPIC, posts });
    }
    res.status(404).json({ error: "not found" });
  });
  api.get("/api/topics", (_req, res) => {
    if (opts.resourceFailure) return res.status(503).json({ error: "temporary" });
    res.json(opts.emptyTopics ? [] : [TOPIC]);
  });
  api.get("/api/jobs", (_req, res) => {
    res.json([JOB]);
  });
  api.get("/api/jobs/:slug", (req, res) => {
    if (opts.resourceFailure) return res.status(503).json({ error: "temporary" });
    if (req.params.slug === JOB.slug) return res.json(JOB);
    res.status(404).json({ error: "not found" });
  });

  return new Promise((resolve) => {
    const httpServer = api.listen(0, "127.0.0.1", () => {
      const port = (httpServer.address() as AddressInfo).port;
      resolve({
        server: api,
        port,
        setMaintenance: (on: boolean) => {
          maintenance = on;
        },
        setPostsMode: (mode) => {
          postsMode = mode;
        },
        getFeaturedHits: () => featuredHits,
        close: () =>
          new Promise<void>((r) => httpServer.close(() => r())),
      });
    });
  });
}

let serverProc: ChildProcess | undefined;
let mockApi: Awaited<ReturnType<typeof startMockApi>> | undefined;
let baseUrl = "";
const serverBundle = path.join(techBlogDir, "dist", "server.mjs");

/**
 * Boot an extra production prerender-server instance pointed at a given API base.
 * Used by the maintenance suite so each scenario gets a fresh process with its
 * own in-process maintenance-status cache (sidestepping the ~10s TTL on the
 * primary server). Returns the base URL and a kill function.
 */
async function startPrerenderServer(
  apiBase: string,
  extraEnv: Record<string, string> = {},
): Promise<{ baseUrl: string; close: () => void }> {
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;
  const proc = spawn("node", [serverBundle], {
    cwd: techBlogDir,
    env: {
      ...process.env,
      PORT: String(port),
      API_BASE: apiBase,
      SITE_URL,
      NODE_ENV: "production",
      ...extraEnv,
    },
    stdio: "inherit",
  });
  await waitForServer(`${url}/robots.txt`);
  return {
    baseUrl: url,
    close: () => {
      if (!proc.killed) proc.kill("SIGTERM");
    },
  };
}

/** Like `get`, but against an explicit base URL (for extra server instances). */
async function getFrom(
  base: string,
  pathname: string,
  ua: string,
): Promise<{ status: number; body: string; headers: Headers }> {
  const r = await fetch(`${base}${pathname}`, { headers: { "user-agent": ua } });
  return { status: r.status, body: await r.text(), headers: r.headers };
}

/** Poll the booting prerender server until it answers (or time out). */
async function waitForServer(url: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url, { headers: { "user-agent": BROWSER_UA } });
      if (r.ok || r.status === 404) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Prerender server did not start within ${timeoutMs}ms`);
}

async function get(pathname: string, ua: string): Promise<{ status: number; body: string; headers: Headers }> {
  const r = await fetch(`${baseUrl}${pathname}`, { headers: { "user-agent": ua } });
  return { status: r.status, body: await r.text(), headers: r.headers };
}

const ROUTE_MATRIX_UAS = {
  browser: BROWSER_UA,
  googlebot: GOOGLEBOT_UA,
  ahrefsBot: AHREFSBOT_UA,
  ahrefsSiteAudit: AHREFS_SITE_AUDIT_UA,
  unknownCrawler: UNKNOWN_CRAWLER_UA,
} as const;

function canonicalUrls(body: string): string[] {
  return [...body.matchAll(/<link rel="canonical" href="([^"]+)" \/>/g)].map(
    (match) => match[1],
  );
}

function ogUrls(body: string): string[] {
  return [...body.matchAll(/<meta property="og:url" content="([^"]+)" \/>/g)].map(
    (match) => match[1],
  );
}
function metaDescriptions(body: string): string[] {
  return [...body.matchAll(/<meta name="description" content="([^"]*)" \/>/g)].map(
    (match) => match[1],
  );
}

function titleTags(body: string): string[] {
  return [...body.split("</head>", 1)[0].matchAll(/<title>([^<]+)<\/title>/g)].map((match) => match[1]);
}

function h1Count(body: string): number {
  return [...body.matchAll(/<h1\b/gi)].length;
}

function expectIndexableHead(
  body: string,
  headers: Headers,
  expectedUrl: string,
): void {
  expect(canonicalUrls(body)).toEqual([expectedUrl]);
  expect(ogUrls(body)).toEqual([expectedUrl]);
  expect(titleTags(body)).toHaveLength(1);
  expect(metaDescriptions(body)).toHaveLength(1);
  expect(metaDescriptions(body)[0].trim().length).toBeGreaterThan(20);
  expect(body).not.toMatch(
    /<meta[^>]+name="robots"[^>]+content="[^"]*noindex/i,
  );
  expect(headers.get("x-robots-tag") ?? "").not.toMatch(/noindex/i);
}

beforeAll(async () => {
  // 1. Build the production server + client. The build needs PORT/BASE_PATH
  //    (vite.config.ts throws without them). We only build if the artifacts
  //    are missing OR always rebuild the server so the test reflects current
  //    source. Building both is the safe, faithful path the task calls for.
  const indexHtml = path.join(techBlogDir, "dist", "public", "index.html");
  if (!existsSync(serverBundle) || !existsSync(indexHtml)) {
    execFileSync("pnpm", ["run", "build"], {
      cwd: techBlogDir,
      env: { ...process.env, PORT: "5000", BASE_PATH: "/" },
      stdio: "inherit",
    });
  } else {
    // Rebuild only the (fast) server bundle so it tracks server.ts changes,
    // reusing the existing client build for speed.
    execFileSync("pnpm", ["run", "build:server"], {
      cwd: techBlogDir,
      env: { ...process.env, PORT: "5000", BASE_PATH: "/" },
      stdio: "inherit",
    });
  }

  // 2. Start the mock API the prerenderer fetches content from.
  mockApi = await startMockApi();

  // 3. Boot the real production server pointed at the mock API.
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProc = spawn("node", [serverBundle], {
    cwd: techBlogDir,
    env: {
      ...process.env,
      PORT: String(port),
      API_BASE: `http://127.0.0.1:${mockApi.port}`,
      SITE_URL,
      NODE_ENV: "production",
    },
    stdio: "inherit",
  });

  await waitForServer(`${baseUrl}/robots.txt`);
}, 120_000);

afterAll(async () => {
  if (serverProc && !serverProc.killed) {
    serverProc.kill("SIGTERM");
  }
  if (mockApi) await mockApi.close();
});

describe("crawler prerendering — content for bots, shell for browsers", () => {
  it("installs one GA4 tag in public heads, never in admin or signed-preview shells", async () => {
    for (const pathname of ["/", `/blog/${ARTICLE.slug}`]) {
      const { status, body } = await get(pathname, BROWSER_UA);
      expect(status).toBe(200);
      const head = body.split("</head>", 1)[0];
      expect(head.match(/googletagmanager\.com\/gtag\/js\?id=G-8BSZZN1V93/g)).toHaveLength(1);
      expect(head).toContain("gtag('config', 'G-8BSZZN1V93', { send_page_view: false })");
      expect(body.slice(head.length)).not.toContain("googletagmanager.com/gtag/js");
    }
    for (const pathname of ["/admin", "/admin/posts/42/edit", "/preview/posts/42"]) {
      const { status, body } = await get(pathname, BROWSER_UA);
      expect(status).toBe(200);
      expect(body).not.toContain("googletagmanager.com/gtag/js");
      expect(body).not.toContain("G-8BSZZN1V93");
    }
  });

  describe("hostname redirect ownership", () => {
    it("does not redirect alternate hosts in the application layer", async () => {
      const instance = await startPrerenderServer(
        `http://127.0.0.1:${mockApi!.port}`,
        { CANONICAL_REDIRECT_ENABLED: "true" },
      );
      try {
        const response = await fetch(
          `${instance.baseUrl}/blog/${ARTICLE.slug}`,
          {
            redirect: "manual",
            headers: {
              host: "mapletechie.com",
              "x-forwarded-proto": "http",
              "user-agent": BROWSER_UA,
            },
          },
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("location")).toBeNull();
      } finally {
        instance.close();
      }
    });
  });

  describe("user-agent-independent route validity and metadata", () => {
    const validRoutes = [
      {
        name: "article",
        path: `/blog/${ARTICLE.slug}`,
        canonical: `${SITE_URL}/blog/${ARTICLE.slug}`,
        crawlerMarker: ARTICLE.title,
      },
      {
        name: "category",
        path: `/category/${CATEGORY.slug}`,
        canonical: `${SITE_URL}/category/${CATEGORY.slug}`,
        crawlerMarker: "Machine Learning",
      },
      {
        name: "encoded tag",
        path: `/tag/${encodeURIComponent(ENCODED_TAG)}`,
        canonical: `${SITE_URL}/tag/${encodeURIComponent(ENCODED_TAG)}`,
        crawlerMarker: `#${ENCODED_TAG}`,
      },
      {
        name: "author",
        path: `/author/${AUTHOR.username}`,
        canonical: `${SITE_URL}/author/${AUTHOR.username}`,
        crawlerMarker: AUTHOR.displayName,
      },
      {
        name: "series",
        path: `/series/${SERIES.slug}`,
        canonical: `${SITE_URL}/series/${SERIES.slug}`,
        crawlerMarker: SERIES.title,
      },
      {
        name: "job",
        path: `/careers/${JOB.slug}`,
        canonical: `${SITE_URL}/careers/${JOB.slug}`,
        crawlerMarker: JOB.title,
      },
    ];
    const invalidRoutes = [
      "/blog/missing-article",
      "/category/missing-category",
      "/tag/missing%20tag",
      "/author/missing-author",
      "/series/missing-series",
      "/careers/missing-job",
    ];

    for (const route of validRoutes) {
      it(`serves valid ${route.name} with 200 and a self-canonical to every identity`, async () => {
        for (const [identity, ua] of Object.entries(ROUTE_MATRIX_UAS)) {
          const { status, body, headers } = await get(route.path, ua);
          expect(status, identity).toBe(200);
          expectIndexableHead(body, headers, route.canonical);
          expect(headers.get("vary"), identity).toContain("User-Agent");
          if (identity === "browser" || identity === "unknownCrawler") {
            expect(body, identity).toContain('<div id="root"></div>');
            if (route.name === "article") {
              expect(h1Count(body), identity).toBe(1);
              expect(body, identity).toContain("Large language models are reshaping");
            } else {
              expect(body, identity).not.toContain(`<h1>${route.crawlerMarker}`);
            }
          } else {
            expect(body, identity).not.toContain('<div id="root"></div>');
            expect(body, identity).toContain(route.crawlerMarker);
            expect(h1Count(body), identity).toBe(1);
          }
        }
      });
    }

    for (const path of invalidRoutes) {
      it(`serves confirmed missing ${path} as a visible noindex 404 to every identity`, async () => {
        for (const [identity, ua] of Object.entries(ROUTE_MATRIX_UAS)) {
          const { status, body, headers } = await get(path, ua);
          expect(status, identity).toBe(404);
          expect(canonicalUrls(body), identity).toEqual([SITE_URL]);
          expect(body, identity).toMatch(
            /<meta[^>]+name="robots"[^>]+content="noindex, nofollow"/i,
          );
          expect(body, identity).toContain("Not Found");
          expect(body, identity).not.toContain('<div id="root"></div>');
          expect(headers.get("cache-control"), identity).toBe("no-store");
        }
      });
    }

    it("preserves a renamed author's 301 redirect for every identity", async () => {
      for (const [identity, ua] of Object.entries(ROUTE_MATRIX_UAS)) {
        const response = await fetch(
          `${baseUrl}/author/${RENAMED_OLD_USERNAME}`,
          { headers: { "user-agent": ua }, redirect: "manual" },
        );
        expect(response.status, identity).toBe(301);
        expect(response.headers.get("location"), identity).toBe(
          `/author/${AUTHOR.username}`,
        );
      }
    });

    it("returns retryable non-cacheable 503s when resource existence cannot be established", async () => {
      const failingApi = await startMockApi({ resourceFailure: true });
      const instance = await startPrerenderServer(
        `http://127.0.0.1:${failingApi.port}`,
      );
      try {
        for (const route of validRoutes) {
          for (const [identity, ua] of Object.entries(ROUTE_MATRIX_UAS)) {
            const { status, body, headers } = await getFrom(
              instance.baseUrl,
              route.path,
              ua,
            );
            expect(status, `${route.name}/${identity}`).toBe(503);
            expect(headers.get("retry-after"), `${route.name}/${identity}`).toBe(
              "60",
            );
            expect(
              headers.get("cache-control"),
              `${route.name}/${identity}`,
            ).toBe("no-store");
            expect(body, `${route.name}/${identity}`).toContain(
              "Temporarily Unavailable",
            );
            expect(body, `${route.name}/${identity}`).not.toContain("Not Found");
          }
        }
      } finally {
        instance.close();
        await failingApi.close();
      }
    });
  });

  describe("initial metadata for static indexable routes", () => {
    const routes = [
      { path: "/", canonical: `${SITE_URL}/` },
      { path: "/blog", canonical: `${SITE_URL}/blog` },
      { path: "/about", canonical: `${SITE_URL}/about` },
      { path: "/contact", canonical: `${SITE_URL}/contact` },
      { path: "/advertise", canonical: `${SITE_URL}/advertise` },
      { path: "/careers", canonical: `${SITE_URL}/careers` },
      { path: "/privacy", canonical: `${SITE_URL}/privacy` },
      { path: "/terms", canonical: `${SITE_URL}/terms` },
    ];

    for (const route of routes) {
      it(`gives ${route.path} one canonical, matching og:url, and no noindex`, async () => {
        for (const ua of [
          BROWSER_UA,
          GOOGLEBOT_UA,
          AHREFS_SITE_AUDIT_UA,
          UNKNOWN_CRAWLER_UA,
        ]) {
          const { status, body, headers } = await get(route.path, ua);
          expect(status).toBe(200);
          expectIndexableHead(body, headers, route.canonical);
          expect(headers.get("vary")).toContain("User-Agent");
          if (ua === GOOGLEBOT_UA) expect(h1Count(body)).toBe(1);
        }
      });
    }
  });

  describe("homepage /", () => {
    it("serves a prerendered body with real content to Googlebot", async () => {
      const { status, body } = await get("/", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("News from Canada and around the world.");
      expect(body).toContain("Latest Articles");
      // JSON-LD entity signal must land in the initial HTML for crawlers.
      expect(body).toContain('"@type":"WebSite"');
      expect(body).toContain('"@type":"Organization"');
      // The featured post should be linked in the prerendered list.
      expect(body).toContain(`${SITE_URL}/blog/${FEATURED_POST.slug}`);
      // Must NOT be the bare SPA shell.
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("serves the SPA shell (empty #root) to a normal browser", async () => {
      const { status, body } = await get("/", BROWSER_UA);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      // The browser shell carries no prerendered article list.
      expect(body).not.toContain("Latest Articles");
    });

    it("injects an LCP hero-image preload into the browser shell", async () => {
      const { status, body } = await get("/", BROWSER_UA);
      expect(status).toBe(200);
      // The featured post's cover must be discoverable from the initial HTML
      // so the browser starts the download before React boots.
      const preload = body.match(/<link rel="preload" as="image"[^>]*>/);
      expect(preload, "hero preload link must be present for browsers").toBeTruthy();
      expect(preload![0]).toContain(`href="${FEATURED_POST.coverImage}"`);
      expect(preload![0]).toContain('fetchpriority="high"');
    });

    it("does NOT inject the hero preload into crawler responses", async () => {
      const { body } = await get("/", GOOGLEBOT_UA);
      expect(body).not.toContain('rel="preload" as="image"');
    });

    it("builds the category links from the live categories API, never a hardcoded list", async () => {
      // A hardcoded homepage category list once linked to categories that no
      // longer existed, handing Bing four 404s. The links must come from
      // whatever /api/categories returns — here, just the mock's "ai".
      const { body } = await get("/", GOOGLEBOT_UA);
      expect(body).toContain(`${SITE_URL}/category/${CATEGORY.slug}`);
      // The name is HTML-escaped when rendered ("&" -> "&amp;").
      expect(body).toContain("AI &amp; Machine Learning");
      for (const phantom of [
        "ai-machine-learning",
        "cybersecurity",
        "electric-vehicles",
        "science-space",
      ]) {
        expect(body, `dead link to /category/${phantom} must not be emitted`).not.toContain(
          `/category/${phantom}`,
        );
      }
    });
  });

  describe("crawler listing API failure handling", () => {
    const listingRoutes = ["/", "/blog"];
    const failureModes = [
      ["server-error", "HTTP 500"],
      ["timeout", "timeout"],
      ["malformed", "malformed JSON"],
      ["invalid-structure", "invalid response structure"],
    ] as const;

    it("serves valid empty post arrays as successful crawler listings", async () => {
      mockApi!.setPostsMode("empty");
      try {
        const responses = await Promise.all(
          listingRoutes.map((route) => get(route, GOOGLEBOT_UA)),
        );
        for (const { status, body } of responses) {
          expect(status).toBe(200);
          expect(body).toContain("No posts yet.");
        }
      } finally {
        mockApi!.setPostsMode("populated");
      }
    });

    for (const [mode, description] of failureModes) {
      it(`returns retryable no-store 503s for ${description} on both crawler listings`, async () => {
        mockApi!.setPostsMode(mode);
        try {
          const responses = await Promise.all(
            listingRoutes.map((route) => get(route, GOOGLEBOT_UA)),
          );
          for (const { status, body, headers } of responses) {
            expect(status).toBe(503);
            expect(headers.get("retry-after")).toBe("60");
            expect(headers.get("cache-control")).toBe("no-store");
            expect(body).toContain("Temporarily Unavailable");
            expect(body).not.toContain("No posts yet.");
          }
        } finally {
          mockApi!.setPostsMode("populated");
        }
      });
    }

    it("keeps both browser routes on the SPA shell when the posts API fails", async () => {
      mockApi!.setPostsMode("server-error");
      try {
        const responses = await Promise.all(
          listingRoutes.map((route) => get(route, BROWSER_UA)),
        );
        for (const { status, body } of responses) {
          expect(status).toBe(200);
          expect(body).toContain('<div id="root">');
          expect(body).not.toContain("Temporarily Unavailable");
        }
      } finally {
        mockApi!.setPostsMode("populated");
      }
    });
  });

  describe("image alt attributes (Bing 'Alt attribute missing')", () => {
    it("backfills alt=\"\" on editor images saved without one, leaving real alts alone", async () => {
      const { status, body } = await get(
        `/blog/${NO_ALT_IMG_ARTICLE.slug}`,
        GOOGLEBOT_UA,
      );
      expect(status).toBe(200);
      // Every <img> in the prerendered page must carry an alt attribute.
      const imgs = body.match(/<img\b[^>]*>/gi) ?? [];
      expect(imgs.length).toBeGreaterThanOrEqual(2);
      for (const img of imgs) {
        expect(img, `img without alt in prerendered output: ${img}`).toMatch(
          /\balt\s*=/i,
        );
      }
      // The image that had real alt text keeps it verbatim.
      expect(body).toContain('alt="A red canoe"');
    });
  });

  describe("title length budget (Bing 'Title too long')", () => {
    const SEO_TITLE_MAX = 65;
    const titleOf = (body: string): string => {
      const m = body.match(/<title>([\s\S]*?)<\/title>/);
      expect(m, "prerendered page must have a <title>").toBeTruthy();
      // Decode the entities htmlEscape produces so we measure real characters.
      return m![1]
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
    };

    it("keeps the brand suffix when a short article title fits", async () => {
      const { body } = await get(`/blog/${ARTICLE.slug}`, GOOGLEBOT_UA);
      expect(titleOf(body)).toBe(`${ARTICLE.title} | Mapletechie`);
    });

    it("drops the brand suffix for a long article title instead of exceeding the cap", async () => {
      const { body } = await get(`/blog/${LONG_TITLE_ARTICLE.slug}`, GOOGLEBOT_UA);
      const title = titleOf(body);
      expect(title.length).toBeLessThanOrEqual(SEO_TITLE_MAX);
      expect(title).not.toContain("| Mapletechie");
      // The headline itself is untouched — only the suffix went.
      expect(title.replace(/…$/, "").length).toBeGreaterThan(0);
      expect(LONG_TITLE_ARTICLE.title.startsWith(title.replace(/…$/, ""))).toBe(true);
    });

    it("stays within the cap on every prerendered page type", async () => {
      const pages = [
        "/",
        "/blog",
        `/blog/${LONG_TITLE_ARTICLE.slug}`,
        `/category/${CATEGORY.slug}`,
        `/tag/${TAG}`,
        `/author/${AUTHOR.username}`,
        "/about",
        "/contact",
        "/careers",
        `/careers/${JOB.slug}`,
        "/does-not-exist-404",
      ];
      for (const p of pages) {
        const { body } = await get(p, GOOGLEBOT_UA);
        const title = titleOf(body);
        expect(title.length, `title too long on ${p}: "${title}"`).toBeLessThanOrEqual(
          SEO_TITLE_MAX,
        );
      }
    });
  });

  describe("site-wide RSS auto-discovery link", () => {
    // The base <head> advertises the site feed via
    // <link rel="alternate" type="application/rss+xml" href=".../api/feed.xml">.
    // It lives OUTSIDE the SEO_HEAD block precisely so crawler prerendering
    // (which replaces that block) can't strip it. These tests fail loudly if
    // a refactor drops it from any prerendered or browser-served page.
    const SITE_FEED_LINK_RE =
      /<link rel="alternate" type="application\/rss\+xml"[^>]*href="[^"]*\/api\/feed\.xml"[^>]*\/?>/;

    it("is present on the prerendered homepage for crawlers", async () => {
      const { status, body } = await get("/", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(
        body,
        "crawler homepage must advertise the site feed in <head>",
      ).toMatch(SITE_FEED_LINK_RE);
    });

    it("is present on the prerendered article page for crawlers", async () => {
      const { status, body } = await get(`/blog/${ARTICLE.slug}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(
        body,
        "crawler article page must advertise the site feed in <head>",
      ).toMatch(SITE_FEED_LINK_RE);
    });

    it("is present in the browser SPA shell too", async () => {
      const { status, body } = await get("/", BROWSER_UA);
      expect(status).toBe(200);
      expect(
        body,
        "browser shell must advertise the site feed in <head>",
      ).toMatch(SITE_FEED_LINK_RE);
    });
  });

  describe("article /blog/:slug", () => {
    it("shows only the latest dates in updated crawler HTML, never raw notes or the full history", async () => {
      const { body } = await get(`/blog/${UPDATED_ARTICLE.slug}`, GOOGLEBOT_UA);
      expect(body).toContain("Published January");
      expect(body).toContain("Last updated September");
      expect(body).not.toContain("PRIVATE REVIEW NOTE MUST NOT APPEAR");
      expect(body).not.toContain("Update history");
      const scripts = [...body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]));
      const article = scripts.find((schema) => schema["@type"] === "BlogPosting");
      expect(article.datePublished).toBe(UPDATED_ARTICLE.publishedAt);
      expect(article.dateModified).toBe(UPDATED_ARTICLE.contentModifiedAt);
    });
    it("serves the full article + JSON-LD to Googlebot", async () => {
      const { status, body } = await get(`/blog/${ARTICLE.slug}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain(`<h1>${ARTICLE.title}</h1>`);
      expect(body).toContain("Large language models are reshaping");
      expect(body).toContain('"@type":"BlogPosting"');
      expect(body).toContain(ARTICLE.author);
      expect(body).toContain(`${SITE_URL}/topics/${TOPIC.slug}`);
      expect(body).toContain(`${SITE_URL}/tag/ai`);
      expect(body).toContain(`${SITE_URL}/tag/machine-learning`);
      expect(body).toContain(`${SITE_URL}/series/${SERIES.slug}`);
      expect(body).toContain(`${SITE_URL}/careers`);
      expect(body).toContain(`${SITE_URL}/about`);
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("does not boot the SPA on already-prerendered crawler HTML", async () => {
      const { status, body } = await get(`/blog/${ARTICLE.slug}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain('type="application/ld+json"');
      expect(body).not.toContain('type="module"');
      expect(body).not.toContain('rel="modulepreload"');
      expect(body).not.toContain("googletagmanager.com/gtag/js");
    });

    it("does not prerender a topic link when the API withholds private or thin-cluster context", async () => {
      const contextlessApi = await startMockApi({ articleTopicContext: false });
      const instance = await startPrerenderServer(`http://127.0.0.1:${contextlessApi.port}`);
      try {
        const { status, body } = await getFrom(
          instance.baseUrl,
          `/blog/${ARTICLE.slug}`,
          GOOGLEBOT_UA,
        );
        expect(status).toBe(200);
        expect(body).not.toContain(`${SITE_URL}/topics/${TOPIC.slug}`);
        expect(body).not.toContain("Part of a topic guide");
      } finally {
        instance.close();
        await contextlessApi.close();
      }
    });

    it("keeps the article's author and publish date in crawler-visible JSON-LD", async () => {
      const { body } = await get(`/blog/${ARTICLE.slug}`, GOOGLEBOT_UA);
      const scripts = [
        ...body.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => JSON.parse(m[1]));
      const article = scripts.find((schema) => schema["@type"] === "BlogPosting");
      expect(article).toMatchObject({
        datePublished: ARTICLE.publishedAt,
        author: { "@type": "Person", name: ARTICLE.author },
      });
      // The current source intentionally emits Article markup, not stale forum
      // markup. Search Console's Discussion forum warning is from an older
      // crawl and will clear after it reprocesses this valid page response.
      expect(scripts.some((schema) => schema["@type"] === "DiscussionForumPosting")).toBe(false);
    });

    it("emits the BreadcrumbList JSON-LD in the prerendered HTML", async () => {
      const { body } = await get(`/blog/${ARTICLE.slug}`, GOOGLEBOT_UA);
      const scripts = [
        ...body.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => JSON.parse(m[1]));
      const crumbs = scripts.find((s) => s["@type"] === "BreadcrumbList");
      expect(crumbs).toBeDefined();
      expect(
        crumbs!.itemListElement.map((i: { name: string }) => i.name),
      ).toEqual(["Home", "Blog", ARTICLE.category, ARTICLE.title]);
      expect(crumbs!.itemListElement.map((i: { position: number }) => i.position)).toEqual([
        1, 2, 3, 4,
      ]);
      expect(crumbs!.itemListElement[3].item).toBe(`${SITE_URL}/blog/${ARTICLE.slug}`);
    });

    it.each([BROWSER_UA, GOOGLEBOT_UA, UNKNOWN_CRAWLER_UA])("links to related articles in the first response for %s", async ua => {
      const { body } = await get(`/blog/${ARTICLE.slug}`, ua);
      expect(body).toContain('<a href="/blog/ai-coverage">AI coverage</a>');
    });

    it("serves a readable article and the interactive app to a normal browser", async () => {
      // The server verifies that the article exists before returning the
      // client shell, so a real article does not carry a false 404 status.
      const { status, body } = await get(`/blog/${ARTICLE.slug}`, BROWSER_UA);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      expect(body).toContain('id="initial-article"');
      expect(body).toContain('type="module"');
      expect(body).toContain('"@type":"BreadcrumbList"');
      expect(body).toContain("Large language models are reshaping");
    });

    it("keeps an unknown article URL as a 404 for a normal browser", async () => {
      const { status, body } = await get("/blog/this-does-not-exist", BROWSER_UA);
      expect(status).toBe(404);
      expect(body).toContain("Article Not Found");
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("does not emit VideoObject JSON-LD for embedded videos on text-first article pages", async () => {
      const { status, body } = await get(`/blog/${EMBED_ARTICLE.slug}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      const scripts = [
        ...body.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => JSON.parse(m[1]));
      const videos = scripts.filter((s) => s["@type"] === "VideoObject");
      expect(videos).toHaveLength(0);
      // The embed and social-preview metadata remain available.
      expect(body).toContain('data-provider="youtube"');
      expect(body).toContain('property="og:video"');
    });

    it("rewrites tweet placeholders into twitter-tweet blockquotes for crawlers only", async () => {
      const { body } = await get(`/blog/${EMBED_ARTICLE.slug}`, GOOGLEBOT_UA);
      expect(body).toContain(
        '<blockquote class="twitter-tweet"><a href="https://x.com/mapletechie/status/1234567890123">https://x.com/mapletechie/status/1234567890123</a></blockquote>',
      );
      // The tweet placeholder div is gone, but other providers keep theirs.
      expect(body).not.toContain('data-provider="twitter"');
      expect(body).toContain('data-provider="youtube"');
      expect(body).toContain('data-provider="instagram"');
      // Fallback links for non-tweet providers survive untouched.
      expect(body).toContain('href="https://www.instagram.com/p/Cxyz_ABC123/"');
    });

    it("keeps interactive embed scripts out of the initial reader", async () => {
      const { body } = await get(`/blog/${EMBED_ARTICLE.slug}`, BROWSER_UA);
      expect(body).toContain('<div id="root">');
      expect(body).not.toContain('"@type":"VideoObject"');
      expect(body).not.toContain("twitter-tweet");
    });

    it("returns 410 for the retired /team page to any client", async () => {
      for (const ua of [GOOGLEBOT_UA, BROWSER_UA]) {
        const { status, body } = await get("/team", ua);
        expect(status).toBe(410);
        expect(body).toContain("Page Permanently Removed");
      }
    });

    it("returns 200 for every other static page and 404 for an unknown path", async () => {
      for (const p of ["/about", "/contact", "/advertise", "/search", "/privacy", "/terms", "/blog", "/careers"]) {
        const { status } = await get(p, BROWSER_UA);
        expect(status, p).toBe(200);
      }
      const { status } = await get("/definitely-not-a-page", BROWSER_UA);
      expect(status).toBe(404);
    });

    it("returns a noindex 404 to Googlebot for an unknown slug", async () => {
      const { status, body } = await get("/blog/this-does-not-exist", GOOGLEBOT_UA);
      expect(status).toBe(404);
      expect(body).toContain("noindex");
    });
  });

  describe("category /category/:slug", () => {
    it("serves a prerendered listing to Googlebot", async () => {
      const { status, body } = await get(`/category/${CATEGORY.slug}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      // CATEGORY.name ("AI & Machine Learning") is HTML-escaped in the body.
      expect(body).toContain("Machine Learning");
      expect(body).toContain(`${SITE_URL}/blog/${FEATURED_POST.slug}`);
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("emits the BreadcrumbList JSON-LD (Home > Blog > Category) in the prerendered HTML", async () => {
      const { body } = await get(`/category/${CATEGORY.slug}`, GOOGLEBOT_UA);
      const scripts = [
        ...body.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => JSON.parse(m[1]));
      const crumbs = scripts.find((s) => s["@type"] === "BreadcrumbList");
      expect(crumbs).toBeDefined();
      expect(
        crumbs!.itemListElement.map((i: { name: string }) => i.name),
      ).toEqual(["Home", "Blog", CATEGORY.name]);
      expect(
        crumbs!.itemListElement.map((i: { position: number }) => i.position),
      ).toEqual([1, 2, 3]);
      expect(crumbs!.itemListElement[2].item).toBe(
        `${SITE_URL}/category/${CATEGORY.slug}`,
      );
    });

    it("advertises the category's own RSS feed via rel=\"alternate\" in the prerendered head", async () => {
      const { body } = await get(`/category/${CATEGORY.slug}`, GOOGLEBOT_UA);
      const links = body.match(
        /<link rel="alternate" type="application\/rss\+xml"[^>]*>/g,
      );
      expect(links, "category prerender must carry an RSS alternate link").toBeTruthy();
      const catLink = links!.find((l) =>
        l.includes(`href="${SITE_URL}/api/category/${CATEGORY.slug}/feed.xml"`),
      );
      expect(catLink, "alternate link must point at the per-category feed URL").toBeTruthy();
      // Title is HTML-escaped ("AI &amp; Machine Learning").
      expect(catLink!).toContain(
        'title="Mapletechie — AI &amp; Machine Learning RSS"',
      );
    });

    it("returns a noindex 404 to Googlebot for an unknown category", async () => {
      const { status, body } = await get("/category/nonexistent", GOOGLEBOT_UA);
      expect(status).toBe(404);
      expect(body).toContain("noindex");
    });
  });

  describe("blog index /blog", () => {
    it("links crawler-visible archive pages so older articles are not orphaned", async () => {
      const pagedApi = await startMockApi({ postCount: 25 });
      const instance = await startPrerenderServer(`http://127.0.0.1:${pagedApi.port}`);
      try {
        const first = await getFrom(instance.baseUrl, "/blog", GOOGLEBOT_UA);
        expect(first.status).toBe(200);
        expect(first.body).toContain(`${SITE_URL}/blog?page=2`);
        expect(first.body).toContain("Archive Story 20");
        expect(first.body).not.toContain("Archive Story 21");

        const second = await getFrom(instance.baseUrl, "/blog?page=2", GOOGLEBOT_UA);
        expect(second.status).toBe(200);
        expectIndexableHead(second.body, second.headers, `${SITE_URL}/blog?page=2`);
        expect(second.body).toContain("Archive Story 21");
        expect(second.body).toContain(`${SITE_URL}/blog`);
      } finally {
        instance.close();
        await pagedApi.close();
      }
    });

    it("serves a prerendered listing to Googlebot", async () => {
      const { status, body } = await get("/blog", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("Latest stories");
      expect(body).not.toContain('<div id="root"></div>');
    });
  });

  describe("evergreen pages", () => {
    it("prerenders /about for Googlebot", async () => {
      const { status, body } = await get("/about", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("About Mapletechie");
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("prerenders /contact for Googlebot", async () => {
      const { status, body } = await get("/contact", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("Contact Mapletechie");
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("prerenders /advertise for Googlebot", async () => {
      const { status, body } = await get("/advertise", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("Partner with Mapletechie");
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("prerenders /privacy for Googlebot", async () => {
      const { status, body } = await get("/privacy", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("<h1>Privacy Policy</h1>");
      expect(body).toContain("other third-party advertising providers");
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("serves the SPA shell to a normal browser at /privacy", async () => {
      // /privacy IS a known SPA route, so browsers get a 200 + shell.
      const { status, body } = await get("/privacy", BROWSER_UA);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      expect(body).not.toContain("<h1>Privacy Policy</h1>");
    });

    it("prerenders /terms for Googlebot", async () => {
      const { status, body } = await get("/terms", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("<h1>Terms of Service</h1>");
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("serves the SPA shell to a normal browser at /terms", async () => {
      // /terms IS a known SPA route, so browsers get a 200 + shell.
      const { status, body } = await get("/terms", BROWSER_UA);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      expect(body).not.toContain("<h1>Terms of Service</h1>");
    });

    it("serves /search as a noindex SPA shell to Googlebot", async () => {
      const { status, body } = await get("/search", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("noindex");
      expect(body).toContain('<div id="root">');
    });
  });

  describe("legacy WordPress paths return 410 Gone", () => {
    const legacyPaths = [
      "/wp-content/plugins/userfeedback-lite/assets/vue",
      "/wp-admin/",
      "/wp-includes/js/jquery.js",
      "/wp-json/wp/v2/posts",
      "/wp-login.php",
      "/xmlrpc.php",
      "/feed",
      "/old-page.php",
    ];

    it.each(legacyPaths)("returns a noindex 410 to Googlebot for %s", async (p) => {
      const { status, body } = await get(p, GOOGLEBOT_UA);
      expect(status).toBe(410);
      expect(body).toContain("noindex");
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("returns 410 to a browser UA too (no soft SPA shell)", async () => {
      const { status, body } = await get(
        "/wp-content/plugins/userfeedback-lite/assets/vue",
        BROWSER_UA,
      );
      expect(status).toBe(410);
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("does not affect normal unknown paths (still 404)", async () => {
      const { status } = await get("/some-random-unknown-page", GOOGLEBOT_UA);
      expect(status).toBe(404);
    });

    it.each([
      "/wp-administer",
      "/blog/history-of-php.php",
      "/feedback",
    ])("does not falsely 410 near-miss path %s", async (p) => {
      const { status } = await get(p, GOOGLEBOT_UA);
      expect(status).toBe(404);
    });
  });

  describe("reported legacy Search Console paths", () => {
    it("lets crawlers reach old category query URLs and see the canonical 301", async () => {
      const r = await fetch(`${baseUrl}/blog?category=gaming`, {
        headers: { "user-agent": GOOGLEBOT_UA },
        redirect: "manual",
      });
      expect(r.status).toBe(301);
      expect(r.headers.get("location")).toBe("/category/gaming");
    });

    it("redirects the old 2025 laptop guide URL to the current 2026 article", async () => {
      const r = await fetch(
        `${baseUrl}/blog/best-laptops-2025-definitive-rankings?utm_source=legacy`,
        {
          headers: { "user-agent": GOOGLEBOT_UA },
          redirect: "manual",
        },
      );
      expect(r.status).toBe(301);
      expect(r.headers.get("location")).toBe(
        "/blog/best-laptops-2026-definitive-rankings?utm_source=legacy",
      );
    });

    it.each([
      ["/category/software-apps", "/category/software"],
      ["/blog/canada-openai-privacy-laws", "/blog/openai-canada-privacy-ruling"],
      ["/openai-hugging-face-incident-ai-regulation-gaps", "/blog/openai-agent-hugging-face-security-test"],
      ["/blog/canada-ai-strategy-adoption-before-rules", "/blog/canada-ai-strategy-rules-come-later"],
      ["/blog/buy-used-phone-canada-checklist", "/blog/used-phone-buyer-checklist-canada"],
      ["/blog/move-whatsapp-chats-iphone-android-safely", "/blog/move-whatsapp-iphone-android"],
      ["/blog/imported-phone-canada-checklist", "/blog/check-imported-phone-canada"],
      ["/blog/browser-password-manager-security", "/blog/browser-vs-password-manager"],
    ])("301-redirects exact legacy replacement %s to %s", async (from, to) => {
      const r = await fetch(`${baseUrl}${from}?utm_source=ahrefs`, {
        headers: { "user-agent": GOOGLEBOT_UA },
        redirect: "manual",
      });
      expect(r.status).toBe(301);
      expect(r.headers.get("location")).toBe(`${to}?utm_source=ahrefs`);
    });

    it.each([
      "/account-recovery-kit-lost-phone",
      "/fix-phone-hotspot-device-cannot-connect",
      "/iran-war-changing-us-military-technology",
      "/blog/internet-router-device-outage-check",
      "/canada-europe-digital-trade-details",
      "/uae-5gw-ai-campus-concentration-resilience",
      "/south-korea-espionage-law-chip-secrets",
      "/anthropic-ai-slowdown-plan-verifiable-gates",
      "/canada-eu-associate-membership-internet-rules",
    ])("keeps the never-published URL %s as a noindex 404", async (pathname) => {
      const { status, body } = await get(pathname, GOOGLEBOT_UA);
      expect(status).toBe(404);
      expect(body).toContain("noindex");
    });

    it("returns 410 for the retired homepage alias", async () => {
      const { status, body } = await get("/home/", GOOGLEBOT_UA);
      expect(status).toBe(410);
      expect(body).toContain("Page Permanently Removed");
    });

    it.each([
      "/blog/mapletechie.com",
      "/author/mapletechie.com",
      "/careers/editor",
    ])("returns a permanent 410 for the retired URL %s", async (pathname) => {
      const { status, body } = await get(pathname, GOOGLEBOT_UA);
      expect(status).toBe(410);
      expect(body).toContain("noindex");
      expect(body).not.toContain('<div id="root"></div>');
    });

    it.each([
      "/blog/kimi-k3-the-chinese-ai-model-silicon-valley-underestimated",
      "/blog/york-university-tech-ambitions-hype-or-real-momentum",
      "/category/science-space",
      "/category/ai-machine-learning",
      "/category/cybersecurity",
    ])("returns a permanent 410 for the retired content URL %s", async (pathname) => {
      const { status, body } = await get(pathname, GOOGLEBOT_UA);
      expect(status).toBe(410);
      expect(body).toContain("noindex");
    });
  });

  describe("author /author/:username", () => {
    it("301-redirects a crawler from a renamed author's old page URL to the current one", async () => {
      // redirect: "manual" so we can observe the 301 itself instead of following it.
      const r = await fetch(`${baseUrl}/author/${RENAMED_OLD_USERNAME}`, {
        headers: { "user-agent": GOOGLEBOT_UA },
        redirect: "manual",
      });
      expect(r.status).toBe(301);
      expect(r.headers.get("location")).toBe(`/author/${AUTHOR.username}`);
    });

    it("serves a prerendered author page + listing to Googlebot", async () => {
      const { status, body } = await get(`/author/${AUTHOR.username}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain(`<h1>${AUTHOR.displayName}</h1>`);
      expect(body).toContain("Founding editor of Mapletechie");
      expect(body).toContain(`${SITE_URL}/blog/${FEATURED_POST.slug}`);
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("links article bylines to the public author archive for crawlers", async () => {
      const { status, body } = await get(`/blog/${ARTICLE.slug}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain(
        `<a href="${SITE_URL}/author/${AUTHOR.username}">${AUTHOR.displayName}</a>`,
      );
    });

    it("serves the SPA shell (not the prerendered page) to a normal browser", async () => {
      const { status, body } = await get(`/author/${AUTHOR.username}`, BROWSER_UA);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      expect(body).not.toContain(`<h1>${AUTHOR.displayName}</h1>`);
    });

    it("emits a minimal ProfilePage for an author without optional profile fields", async () => {
      const { status, body } = await get(`/author/${PLAIN_AUTHOR.username}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain(`<h1>${PLAIN_AUTHOR.displayName}</h1>`);
      const scripts = [...body.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)]
        .map(([, json]) => JSON.parse(json));
      const profile = scripts.find((d) => d["@type"] === "ProfilePage");
      expect(profile).toBeDefined();
      expect(profile.mainEntity["@type"]).toBe("Person");
      expect(profile.mainEntity.name).toBe(PLAIN_AUTHOR.displayName);
    });

    it("emits ProfilePage JSON-LD with the bio for an author with only a bio", async () => {
      const { status, body } = await get(`/author/${BIO_ONLY_AUTHOR.username}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      const scripts = [...body.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)]
        .map(([, json]) => JSON.parse(json));
      const profile = scripts.find((d) => d["@type"] === "ProfilePage");
      expect(profile).toBeDefined();
      expect(profile.mainEntity.name).toBe(BIO_ONLY_AUTHOR.displayName);
      expect(profile.mainEntity.description).toBe(BIO_ONLY_AUTHOR.bio);
    });

    it("emits ProfilePage JSON-LD with rich Person data for the founder", async () => {
      const { status, body } = await get(`/author/${AUTHOR.username}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      const scripts = [...body.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)]
        .map(([, json]) => JSON.parse(json));
      const profile = scripts.find((d) => d["@type"] === "ProfilePage");
      expect(profile).toBeDefined();
      const person = profile.mainEntity;
      expect(person["@type"]).toBe("Person");
      expect(person.name).toBe("Matthew Mbaka");
      expect(person.alternateName).toBe("Matthew Mbaka Ogbu");
      expect(person.address.addressLocality).toBe("Thunder Bay");
      expect(person.memberOf.name).toBe("Canadian Youth Road Safety Council");
      expect(person.sameAs).toContain("https://townzest.ca");
      // Visible links back up the sameAs claims.
      expect(body).toContain('href="https://townzest.ca"');
      expect(body).toContain("Canadian Youth Road Safety Council");
    });

    it("emits the BreadcrumbList JSON-LD (Home > Author) in the prerendered HTML", async () => {
      const { body } = await get(`/author/${AUTHOR.username}`, GOOGLEBOT_UA);
      const scripts = [
        ...body.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => JSON.parse(m[1]));
      const crumbs = scripts.find((s) => s["@type"] === "BreadcrumbList");
      expect(crumbs).toBeDefined();
      expect(
        crumbs!.itemListElement.map((i: { name: string }) => i.name),
      ).toEqual(["Home", AUTHOR.displayName]);
      expect(crumbs!.itemListElement[1].item).toBe(
        `${SITE_URL}/author/${AUTHOR.username}`,
      );
    });

    it("emits the BreadcrumbList even for an author with no structured profile fields", async () => {
      const { body } = await get(`/author/${PLAIN_AUTHOR.username}`, GOOGLEBOT_UA);
      const scripts = [
        ...body.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => JSON.parse(m[1]));
      const crumbs = scripts.find((s) => s["@type"] === "BreadcrumbList");
      expect(crumbs).toBeDefined();
      expect(
        crumbs!.itemListElement.map((i: { name: string }) => i.name),
      ).toEqual(["Home", PLAIN_AUTHOR.displayName]);
    });

    it("returns a noindex 404 to Googlebot for an unknown author", async () => {
      const { status, body } = await get("/author/nobody", GOOGLEBOT_UA);
      expect(status).toBe(404);
      expect(body).toContain("noindex");
    });
  });

  describe("tag /tag/:tag", () => {
    it("redirects safe historical tag aliases to one canonical lowercase URL", async () => {
      for (const [path, expected] of [
        ["/tag/Cybersecurity", "/tag/cybersecurity"],
        ["/tag/Business%20%26amp%3B%20Policy", "/tag/business%20%26%20policy"],
      ] as const) {
        const response = await fetch(`${baseUrl}${path}`, {
          redirect: "manual",
          headers: { "user-agent": GOOGLEBOT_UA },
        });
        expect(response.status).toBe(301);
        expect(response.headers.get("location")).toBe(expected);
      }
    });

    it("serves a prerendered tag archive + listing to Googlebot", async () => {
      const { status, body } = await get(`/tag/${TAG}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain(`<h1>#${TAG}</h1>`);
      expect(body).toContain(`${SITE_URL}/blog/${FEATURED_POST.slug}`);
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("serves a populated encoded buying-guide-style tag", async () => {
      const { status, body } = await get(
        `/tag/${encodeURIComponent(ENCODED_TAG)}`,
        GOOGLEBOT_UA,
      );
      expect(status).toBe(200);
      expect(body).toContain(`<h1>#${ENCODED_TAG}</h1>`);
      expect(body).toContain(`${SITE_URL}/blog/${FEATURED_POST.slug}`);
    });

    it("noindexes a populated tag archive until it has three articles", async () => {
      const { status, body } = await get(`/tag/${THIN_TAG}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain(`<h1>#${THIN_TAG}</h1>`);
      expect(body).toContain('content="noindex, follow"');
      expect(canonicalUrls(body)).toEqual([`${SITE_URL}/tag/${THIN_TAG}`]);
    });

    it("emits the BreadcrumbList JSON-LD (Home > Blog > #tag) in the prerendered HTML", async () => {
      const { body } = await get(`/tag/${TAG}`, GOOGLEBOT_UA);
      const scripts = [
        ...body.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => JSON.parse(m[1]));
      const crumbs = scripts.find((s) => s["@type"] === "BreadcrumbList");
      expect(crumbs).toBeDefined();
      expect(
        crumbs!.itemListElement.map((i: { name: string }) => i.name),
      ).toEqual(["Home", "Blog", `#${TAG}`]);
      expect(
        crumbs!.itemListElement.map((i: { position: number }) => i.position),
      ).toEqual([1, 2, 3]);
      expect(crumbs!.itemListElement[2].item).toBe(
        `${SITE_URL}/tag/${encodeURIComponent(TAG)}`,
      );
    });

    it("serves the SPA shell (not the prerendered archive) to a normal browser", async () => {
      const { status, body } = await get(`/tag/${TAG}`, BROWSER_UA);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      expect(body).not.toContain(`${SITE_URL}/blog/${FEATURED_POST.slug}`);
    });

    it("returns a noindex 404 to Googlebot for a tag with no posts", async () => {
      const { status, body } = await get("/tag/nonexistent", GOOGLEBOT_UA);
      expect(status).toBe(404);
      expect(body).toContain("noindex");
    });
  });

  describe("series /series/:slug", () => {
    it("serves a prerendered series page + listing to Googlebot", async () => {
      const { status, body } = await get(`/series/${SERIES.slug}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain(`<h1>${SERIES.title}</h1>`);
      expect(body).toContain("Articles in this series");
      expect(body).toContain(`${SITE_URL}/blog/${FEATURED_POST.slug}`);
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("emits the BreadcrumbList JSON-LD (Home > Blog > Series) in the prerendered HTML", async () => {
      const { body } = await get(`/series/${SERIES.slug}`, GOOGLEBOT_UA);
      const scripts = [
        ...body.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => JSON.parse(m[1]));
      const crumbs = scripts.find((s) => s["@type"] === "BreadcrumbList");
      expect(crumbs).toBeDefined();
      expect(
        crumbs!.itemListElement.map((i: { name: string }) => i.name),
      ).toEqual(["Home", "Blog", SERIES.title]);
      expect(
        crumbs!.itemListElement.map((i: { position: number }) => i.position),
      ).toEqual([1, 2, 3]);
      expect(crumbs!.itemListElement[2].item).toBe(
        `${SITE_URL}/series/${SERIES.slug}`,
      );
    });

    it("serves the SPA shell (not the prerendered page) to a normal browser", async () => {
      const { status, body } = await get(`/series/${SERIES.slug}`, BROWSER_UA);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      expect(body).not.toContain("Articles in this series");
    });

    it("returns a noindex 404 to Googlebot for an unknown series", async () => {
      const { status, body } = await get("/series/nonexistent", GOOGLEBOT_UA);
      expect(status).toBe(404);
      expect(body).toContain("noindex");
    });
  });

  describe("topics /topics/:slug", () => {
    it("prerenders eligible topic content, canonical metadata, and article links for crawlers", async () => {
      const { status, body, headers } = await get(`/topics/${TOPIC.slug}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain(`<h1>${TOPIC.name}</h1>`);
      expect(body).toContain(TOPIC.introduction);
      expect(body).toContain("Articles in this topic");
      expect(body).toContain("Pillar article");
      expect(body).toContain("Recent supporting coverage");
      expect(body.indexOf("The Newest Supporting Story")).toBeLessThan(
        body.indexOf("An Earlier Supporting Story"),
      );
      expect(body).toContain(`${SITE_URL}/blog/${FEATURED_POST.slug}`);
      expect(body).not.toContain('<div id="root"></div>');
      expectIndexableHead(body, headers, `${SITE_URL}/topics/${TOPIC.slug}`);
    });

    it("emits the topic breadcrumb trail and returns a browser SPA shell", async () => {
      const crawler = await get(`/topics/${TOPIC.slug}`, GOOGLEBOT_UA);
      const scripts = [
        ...crawler.body.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => JSON.parse(m[1]));
      const crumbs = scripts.find((s) => s["@type"] === "BreadcrumbList");
      expect(crumbs?.itemListElement.map((i: { name: string }) => i.name)).toEqual([
        "Home",
        "Topics",
        TOPIC.name,
      ]);

      const browser = await get(`/topics/${TOPIC.slug}`, BROWSER_UA);
      expect(browser.status).toBe(200);
      expect(browser.body).toContain('<div id="root">');
      expect(browser.body).not.toContain("Articles in this topic");
    });

    it("returns a noindex 404 for an unknown topic", async () => {
      const { status, body } = await get("/topics/nonexistent", GOOGLEBOT_UA);
      expect(status).toBe(404);
      expect(body).toContain("noindex");
    });
  });

  describe("topics index /topics", () => {
    it("prerenders eligible topic links and serves the SPA shell to browsers", async () => {
      const { status, body, headers } = await get("/topics", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("<h1>Topics</h1>");
      expect(body).toContain(`${SITE_URL}/topics/${TOPIC.slug}`);
      expectIndexableHead(body, headers, `${SITE_URL}/topics`);

      const browser = await get("/topics", BROWSER_UA);
      expect(browser.status).toBe(200);
      expect(browser.body).toContain('<div id="root">');
      expect(browser.body).not.toContain(`${SITE_URL}/topics/${TOPIC.slug}`);
    });

    it("returns noindex 404 when there are no eligible public topics", async () => {
      const emptyApi = await startMockApi({ emptyTopics: true });
      const instance = await startPrerenderServer(`http://127.0.0.1:${emptyApi.port}`);
      try {
        const { status, body } = await getFrom(instance.baseUrl, "/topics", GOOGLEBOT_UA);
        expect(status).toBe(404);
        expect(body).toContain("noindex");
        expect(body).not.toContain(`${SITE_URL}/topics/${TOPIC.slug}`);
      } finally {
        instance.close();
        await emptyApi.close();
      }
    });

    it("returns noindex 404 for a topic with fewer than three published posts", async () => {
      const tooSmallApi = await startMockApi({ topicPostCount: 2 });
      const instance = await startPrerenderServer(`http://127.0.0.1:${tooSmallApi.port}`);
      try {
        const { status, body } = await getFrom(
          instance.baseUrl,
          `/topics/${TOPIC.slug}`,
          GOOGLEBOT_UA,
        );
        expect(status).toBe(404);
        expect(body).toContain("noindex");
      } finally {
        instance.close();
        await tooSmallApi.close();
      }
    });
  });

  describe("careers /careers and /careers/:slug", () => {
    it("serves a prerendered careers listing to Googlebot", async () => {
      const { status, body } = await get("/careers", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("Careers at Mapletechie");
      expect(body).toContain(`${SITE_URL}/careers/${JOB.slug}`);
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("serves the SPA shell to a normal browser at /careers", async () => {
      // /careers IS a known SPA route, so browsers get a 200 + shell.
      const { status, body } = await get("/careers", BROWSER_UA);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      expect(body).not.toContain("Careers at Mapletechie");
    });

    it("serves the full job posting + JSON-LD to Googlebot", async () => {
      const { status, body } = await get(`/careers/${JOB.slug}`, GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain(`<h1>${JOB.title}</h1>`);
      expect(body).toContain('"@type":"JobPosting"');
      expect(body).toContain("senior editor to lead coverage");
      expect(body).not.toContain('<div id="root"></div>');
    });

    it("serves the SPA shell (not the prerendered job) to a normal browser", async () => {
      const { status, body } = await get(`/careers/${JOB.slug}`, BROWSER_UA);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      expect(body).not.toContain('"@type":"JobPosting"');
    });

    it("returns a noindex 404 to Googlebot for an unknown job", async () => {
      const { status, body } = await get("/careers/not-a-real-job", GOOGLEBOT_UA);
      expect(status).toBe(404);
      expect(body).toContain("noindex");
    });
  });

  describe("static asset fallthrough", () => {
    it("serves /robots.txt without blocking legacy category redirects", async () => {
      const { status, body } = await get("/robots.txt", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("User-agent");
      expect(body).not.toContain("Disallow: /blog?");
      expect(body).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`);
      expect(body).not.toContain(`Sitemap: ${SITE_URL}/api/sitemap.xml`);
      expect(body).not.toContain('<div id="root">');
    });

    it("serves a dynamic /sitemap.xml index pointing at the canonical domain", async () => {
      const { status, body } = await get("/sitemap.xml", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("<sitemapindex");
      expect(body).toContain(`<loc>${SITE_URL}/api/sitemap.xml</loc>`);
      expect(body).not.toContain("<loc>mapletechie/");
      expect(body).not.toContain('<div id="root">');
    });
  });

  describe("regression guard — no prerendered route may serve the bare shell to a crawler", () => {
    const prerendered = [
      "/",
      `/blog/${ARTICLE.slug}`,
      `/category/${CATEGORY.slug}`,
      "/blog",
      "/about",
      "/contact",
      "/advertise",
      "/privacy",
      "/terms",
      `/author/${AUTHOR.username}`,
      `/tag/${TAG}`,
      `/series/${SERIES.slug}`,
      "/careers",
      `/careers/${JOB.slug}`,
    ];
    it.each(prerendered)("%s does not return an empty #root to Googlebot", async (route) => {
      const { body } = await get(route, GOOGLEBOT_UA);
      expect(body, `${route} served the bare SPA shell to a crawler`).not.toContain(
        '<div id="root"></div>',
      );
    });
  });
});

// This suite proves the maintenance gate reports a *temporary* outage (HTTP 503
// + Retry-After) to crawlers and browsers during maintenance, instead of
// serving a 200 that risks de-indexing real pages — while keeping /admin
// reachable and static assets (robots.txt) served. Each scenario boots its own
// dedicated server process so the maintenance state is fixed at boot and the
// server's ~10s in-process status cache never has to be waited out.
describe("maintenance gate — temporary-outage signal during maintenance", () => {
  let maintApi: Awaited<ReturnType<typeof startMockApi>> | undefined;
  let maintServer: { baseUrl: string; close: () => void } | undefined;
  let failOpenServer: { baseUrl: string; close: () => void } | undefined;
  let deadApiBase = "";

  beforeAll(async () => {
    // 1. A mock API stuck in maintenance, plus a server pointed at it.
    maintApi = await startMockApi({ maintenance: true });
    maintServer = await startPrerenderServer(`http://127.0.0.1:${maintApi.port}`);

    // 2. A server pointed at a dead API port (nothing listening) so the status
    //    fetch fails — the gate must fail OPEN and keep serving the site.
    const deadPort = await getFreePort();
    deadApiBase = `http://127.0.0.1:${deadPort}`;
    failOpenServer = await startPrerenderServer(deadApiBase);
  }, 120_000);

  afterAll(() => {
    maintServer?.close();
    failOpenServer?.close();
    return maintApi?.close();
  });

  describe("public pages return 503 + Retry-After while down", () => {
    // All public pages — including the homepage `/`, whose hero-preload
    // handler defers to the gate during maintenance — flow through the gate
    // for BOTH crawlers and browsers.
    const publicPaths = ["/", "/about", "/blog", `/blog/${ARTICLE.slug}`, `/category/${CATEGORY.slug}`];

    for (const ua of [
      { name: "Googlebot", value: GOOGLEBOT_UA },
      { name: "a browser", value: BROWSER_UA },
    ]) {
      it.each(publicPaths)(`%s returns 503 + Retry-After to ${ua.name}`, async (route) => {
        const { status, headers, body } = await getFrom(maintServer!.baseUrl, route, ua.value);
        expect(status, `${route} should be 503 during maintenance`).toBe(503);
        expect(headers.get("retry-after")).toBe("3600");
        // The maintenance shell must not leak the prerendered article/listing.
        expect(body).not.toContain('"@type":"NewsArticle"');
      });
    }
  });

  describe("admin panel and static assets stay reachable while down", () => {
    it.each(["/admin", "/admin/login"])("%s is NOT gated (stays reachable)", async (route) => {
      const { status } = await getFrom(maintServer!.baseUrl, route, BROWSER_UA);
      expect(status, `${route} must stay reachable during maintenance`).not.toBe(503);
      expect(status).toBe(200);
    });

    it("/robots.txt is still served (200) by static middleware", async () => {
      const { status, body } = await getFrom(maintServer!.baseUrl, "/robots.txt", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("User-agent");
    });
  });

  describe("gate fails open when the status endpoint is unreachable", () => {
    it.each(["/about", "/blog"])("%s serves the site (not 503) to a browser", async (route) => {
      const { status } = await getFrom(failOpenServer!.baseUrl, route, BROWSER_UA);
      expect(status, `${route} should fail open when status is unreachable`).not.toBe(503);
      expect(status).toBe(200);
    });

    it("/about serves prerendered content (not 503) to Googlebot", async () => {
      const { status, body } = await getFrom(failOpenServer!.baseUrl, "/about", GOOGLEBOT_UA);
      expect(status).toBe(200);
      expect(body).toContain("About Mapletechie");
    });
  });
});

// Recovery path: when maintenance is flipped back OFF, the server must stop
// answering 503 and serve real content again once its in-process status cache
// expires. The 503 responses must carry `Cache-Control: no-store` so shared
// caches/CDNs never pin the outage page past the maintenance window. The
// server's cache TTL is shrunk via the MAINT_TTL_MS env override so the test
// exercises real cache expiry without a 10-second wait.
describe("maintenance gate — recovery after maintenance ends", () => {
  const SHORT_TTL_MS = 500;
  let api: Awaited<ReturnType<typeof startMockApi>> | undefined;
  let server: { baseUrl: string; close: () => void } | undefined;

  beforeAll(async () => {
    // Boot in maintenance mode with a short status-cache TTL.
    api = await startMockApi({ maintenance: true });
    server = await startPrerenderServer(`http://127.0.0.1:${api.port}`, {
      MAINT_TTL_MS: String(SHORT_TTL_MS),
    });
  }, 120_000);

  afterAll(() => {
    server?.close();
    return api?.close();
  });

  it("serves 503 with Cache-Control: no-store while down, then recovers to 200 with real content", async () => {
    // 1. While down: public pages are 503 and explicitly uncacheable.
    for (const route of ["/", "/about", `/blog/${ARTICLE.slug}`]) {
      const { status, headers } = await getFrom(server!.baseUrl, route, GOOGLEBOT_UA);
      expect(status, `${route} should be 503 during maintenance`).toBe(503);
      expect(
        headers.get("cache-control"),
        `${route} 503 must be no-store so CDNs never cache the outage page`,
      ).toBe("no-store");
      expect(headers.get("retry-after")).toBe("3600");
    }
    // A browser hit gets the same uncacheable 503.
    const browserDown = await getFrom(server!.baseUrl, "/about", BROWSER_UA);
    expect(browserDown.status).toBe(503);
    expect(browserDown.headers.get("cache-control")).toBe("no-store");

    // 2. Maintenance ends.
    api!.setMaintenance(false);

    // 3. Wait out the server's in-process status cache TTL (plus margin) so
    //    the next request re-fetches the (now healthy) status.
    await new Promise((r) => setTimeout(r, SHORT_TTL_MS + 300));

    // 4. Recovered: real prerendered content for crawlers…
    const article = await getFrom(server!.baseUrl, `/blog/${ARTICLE.slug}`, GOOGLEBOT_UA);
    expect(article.status, "article should be 200 after maintenance ends").toBe(200);
    expect(article.body).toContain(ARTICLE.title);
    expect(article.body).toContain('"@type":"BlogPosting"');

    const about = await getFrom(server!.baseUrl, "/about", GOOGLEBOT_UA);
    expect(about.status).toBe(200);
    expect(about.body).toContain("About Mapletechie");

    // …and the normal SPA shell (not a 503) for browsers.
    const browserUp = await getFrom(server!.baseUrl, "/about", BROWSER_UA);
    expect(browserUp.status).toBe(200);
  }, 30_000);
});

describe("featured-post cache on the homepage critical path", () => {
  // A fresh server instance so the primary suite's cache state can't leak in.
  let api: Awaited<ReturnType<typeof startMockApi>> | undefined;
  let server: Awaited<ReturnType<typeof startPrerenderServer>> | undefined;

  afterAll(async () => {
    server?.close();
    if (api) await api.close();
  });

  it("only calls /api/posts/featured once for repeated homepage hits within the TTL", async () => {
    api = await startMockApi();
    server = await startPrerenderServer(`http://127.0.0.1:${api.port}`, {
      FEATURED_TTL_MS: "60000",
    });

    const first = await getFrom(server.baseUrl, "/", BROWSER_UA);
    expect(first.status).toBe(200);
    expect(first.body).toMatch(/<link rel="preload" as="image"/);

    const second = await getFrom(server.baseUrl, "/", BROWSER_UA);
    expect(second.status).toBe(200);
    expect(second.body).toMatch(/<link rel="preload" as="image"/);

    // Two page views, one upstream lookup — the cache served the second.
    expect(api.getFeaturedHits()).toBe(1);
  }, 30_000);
});
