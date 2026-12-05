// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AdminPostForm from "../src/pages/admin/AdminPostForm";

const state = vi.hoisted(() => ({ post: undefined as any, role: "admin" }));
vi.mock("@/context/AdminContext", () => ({ useAdmin: () => ({ user: { id: 1, displayName: "Editor", role: state.role }, token: null }) }));
vi.mock("@workspace/api-client-react", () => ({
  useListCategories: () => ({ data: [{ id: 1, slug: "news", name: "News" }] }),
  useListEditors: () => ({ data: [{ id: 1, displayName: "Editor" }, { id: 2, displayName: "Matthew Leo" }, { id: 3, displayName: "Mapletechie" }] }),
  useGetPost: () => ({ data: state.post }), getGetPostQueryKey: () => ["post"],
  useCreatePost: () => ({}), useUpdatePost: () => ({}),
}));
vi.mock("@/components/admin/AdminShell", () => ({ AdminShell: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/components/RichTextEditor", () => ({ RichTextEditor: ({ value }: any) => <textarea aria-label="Article content" value={value} readOnly /> }));
vi.mock("@/components/ImageUploadField", () => ({ ImageUploadField: () => null }));
vi.mock("@/components/admin/ArticleRevisions", () => ({ ArticleRevisions: () => null }));

beforeEach(() => { state.post = undefined; state.role = "admin"; });
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("opens an older saved draft without losing its writing or crashing on newer fields", () => {
  localStorage.setItem("mapletechie-draft:new", JSON.stringify({
    form: { title: "My saved article", content: "<p>Do not lose this writing.</p>", category: "news" },
    savedAt: Date.now(),
  }));
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(<QueryClientProvider client={new QueryClient()}><AdminPostForm /></QueryClientProvider>);
  expect(screen.getByDisplayValue("My saved article")).toBeTruthy();
  expect(screen.getByDisplayValue("<p>Do not lose this writing.</p>")).toBeTruthy();
  expect(screen.getByRole("button", { name: "News" }).className).toContain("bg-orange-600");
});

it("recovers valid writing when optional saved fields have invalid types", () => {
  localStorage.setItem("mapletechie-draft:new", JSON.stringify({ form: {
    title: "Recoverable writing", content: "<p>Still here.</p>", seoTitle: null,
    categories: "news", pros: [], rating: 5, primaryCategory: null,
  } }));
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(<QueryClientProvider client={new QueryClient()}><AdminPostForm /></QueryClientProvider>);
  expect(screen.getByDisplayValue("Recoverable writing")).toBeTruthy();
  expect(screen.getByDisplayValue("<p>Still here.</p>")).toBeTruthy();
});

for (const status of ["published", "draft"]) {
  it(`preserves the saved author when recovering an old ${status} edit`, () => {
    state.post = { id: 42, title: "Saved article", content: "<p>Saved</p>",
      author: "Matthew Leo", authorId: 2, status, categories: [], slug: "saved-article" };
    localStorage.setItem("mapletechie-draft:42", JSON.stringify({ form: {
      title: "Recovered writing", content: "<p>Unsaved writing</p>",
      author: "Mapletechie", authorId: 3,
    } }));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<QueryClientProvider client={new QueryClient()}><AdminPostForm postId={42} /></QueryClientProvider>);
    expect(screen.getByDisplayValue("Recovered writing")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Author" }).textContent).toBe("Matthew Leo");
    expect(screen.queryByRole("button", { name: "Confirm & reassign author" })).toBeNull();
  });
}

it("shows the article author to an editor working on someone else's post", () => {
  state.role = "editor";
  state.post = { id: 42, title: "Saved article", content: "<p>Saved</p>",
    author: "Matthew Leo", authorId: 2, status: "published", categories: [], slug: "saved-article" };
  render(<QueryClientProvider client={new QueryClient()}><AdminPostForm postId={42} /></QueryClientProvider>);
  expect(screen.getByRole("textbox", { name: "Author" }).getAttribute("value")).toBe("Matthew Leo");
});
