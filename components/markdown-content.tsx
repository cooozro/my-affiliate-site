import type { ReactNode } from "react";
import type { Components } from "react-markdown";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import {
  dedentIndentedHtmlTags,
  looksLikeHtmlDocument,
  prepareHtmlDocument,
} from "@/lib/content-html";
import { headingIdForHelpNav } from "@/lib/help-nav";

function plainTextFromChildren(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(plainTextFromChildren).join("");
  if (children && typeof children === "object" && "props" in children) {
    const props = (children as { props?: { children?: ReactNode } }).props;
    return plainTextFromChildren(props?.children ?? "");
  }
  return "";
}

function markdownUrlTransform(url: string): string {
  if (url.startsWith("cta-primary:") || url.startsWith("cta-secondary:")) {
    return url;
  }
  return defaultUrlTransform(url);
}


function omitHastNode<T extends Record<string, unknown>>(props: T): Omit<T, "node"> {
  const { node: _node, ...rest } = props;
  return rest;
}

const markdownComponents: Components = {
  h2: ({ children, ...props }) => {
    const anchorId = headingIdForHelpNav(plainTextFromChildren(children));
    return (
    <h2
      id={anchorId}
      className="mb-4 mt-10 scroll-mt-24 font-serif text-2xl font-bold leading-snug text-foreground first:mt-0"
      {...omitHastNode(props as Record<string, unknown>)}
    >
      {children}
    </h2>
    );
  },
  h3: ({ children, ...props }) => (
    <h3
      className="mb-3 mt-8 font-serif text-xl font-semibold leading-snug text-foreground"
      {...omitHastNode(props as Record<string, unknown>)}
    >
      {children}
    </h3>
  ),
  p: ({ children, ...props }) => (
    <p
      className="mb-6 font-serif text-[1.0625rem] leading-[1.85] text-foreground/90"
      {...omitHastNode(props as Record<string, unknown>)}
    >
      {children}
    </p>
  ),
  ul: ({ children, ...props }) => (
    <ul
      className="mb-6 list-disc space-y-2 pl-6 font-serif text-[1.0625rem] leading-[1.85] text-foreground/90"
      {...props}
    >
      {children}
    </ul>
  ),
  ol: ({ children, ...props }) => (
    <ol
      className="mb-6 list-decimal space-y-2 pl-6 font-serif text-[1.0625rem] leading-[1.85] text-foreground/90"
      {...props}
    >
      {children}
    </ol>
  ),
  li: ({ children, ...props }) => (
    <li className="pl-1" {...props}>
      {children}
    </li>
  ),
  a: ({ children, href, ...props }) => {
    if (typeof href === "string" && href.startsWith("cta-primary:")) {
      return (
        <a
          href={href.slice("cta-primary:".length)}
          className="mb-4 flex w-full max-w-md items-center justify-center rounded-xl bg-accent px-8 py-4 text-center font-sans text-base font-semibold text-white shadow-md transition hover:opacity-90 sm:mx-auto"
          {...props}
        >
          {children}
        </a>
      );
    }

    if (typeof href === "string" && href.startsWith("cta-secondary:")) {
      return (
        <a
          href={href.slice("cta-secondary:".length)}
          className="flex w-full max-w-md items-center justify-center rounded-xl border border-border bg-surface px-8 py-3.5 text-center font-sans text-sm font-medium text-foreground transition hover:bg-muted sm:mx-auto"
          {...props}
        >
          {children}
        </a>
      );
    }

    return (
      <a
        href={href}
        className="font-medium text-accent underline decoration-accent/30 underline-offset-4 transition hover:decoration-accent"
        target={href?.startsWith("http") ? "_blank" : undefined}
        rel={href?.startsWith("http") ? "noopener noreferrer" : undefined}
        {...props}
      >
        {children}
      </a>
    );
  },
  blockquote: ({ children, ...props }) => (
    <blockquote
      className="mb-6 border-l-4 border-accent/40 pl-5 font-serif italic text-muted-foreground"
      {...props}
    >
      {children}
    </blockquote>
  ),
  table: ({ children, ...props }) => (
    <div className="-mx-4 mb-6 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <table
        className="w-full min-w-[32rem] border-collapse font-sans text-xs leading-snug text-foreground/90 sm:min-w-0 sm:text-sm sm:leading-normal"
        {...props}
      >
        {children}
      </table>
    </div>
  ),
  th: ({ children, ...props }) => (
    <th
      className="border border-border bg-muted px-2 py-2 text-left align-top font-semibold sm:px-4 sm:py-2.5"
      {...props}
    >
      {children}
    </th>
  ),
  td: ({ children, ...props }) => (
    <td
      className="break-words border border-border px-2 py-2 align-top sm:px-4 sm:py-2.5"
      {...props}
    >
      {children}
    </td>
  ),
  img: ({ src, alt }) => {
    if (!src || typeof src !== "string") {
      return null;
    }

    // Keep the static `/images/posts/...` src so deployed files are served by
    // the static host/CDN (Workers Static Assets = 0 ms CPU). Images uploaded
    // since the last deploy miss the static file and are rewritten by
    // next.config.js (afterFiles) to /api/media/posts/... → GitHub fallback.
    const resolvedSrc = src;

    return (
      <span className="my-8 block overflow-hidden rounded-xl border border-border/60">
        {/* Manual HTML / body uploads: native img avoids next/image remote allowlist gaps */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={resolvedSrc}
          alt={typeof alt === "string" ? alt : ""}
          className="h-auto w-full object-cover"
          loading="lazy"
        />
      </span>
    );
  },
  hr: (props) => <hr className="my-10 border-border" {...props} />,
  strong: ({ children, ...props }) => (
    <strong className="font-semibold text-foreground" {...props}>
      {children}
    </strong>
  ),
  code: ({ children, className, ...props }) => {
    const isBlock = className?.includes("language-");

    if (isBlock) {
      return (
        <code
          className={`${className} block overflow-x-auto rounded-lg bg-muted px-4 py-3 font-mono text-sm`}
          {...props}
        >
          {children}
        </code>
      );
    }

    return (
      <code
        className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.9em] text-foreground"
        {...props}
      >
        {children}
      </code>
    );
  },
  pre: ({ children, ...props }) => (
    <pre className="mb-6 overflow-x-auto rounded-lg bg-muted" {...props}>
      {children}
    </pre>
  ),
};

type MarkdownContentProps = {
  content: string;
  className?: string;
};

export function MarkdownContent({ content, className = "" }: MarkdownContentProps) {
  if (!content.trim()) {
    return null;
  }

  // Full HTML bodies (manual write) — do not run through markdown indented-code rules.
  if (looksLikeHtmlDocument(content)) {
    return (
      <div
        className={`prose-custom prose-html ${className}`}
        dangerouslySetInnerHTML={{ __html: prepareHtmlDocument(content) }}
      />
    );
  }

  // Mixed markdown + HTML: dedent tag lines so rehype-raw can parse them.
  const prepared = dedentIndentedHtmlTags(content);

  return (
    <div className={`prose-custom ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw]}
        components={markdownComponents}
        urlTransform={markdownUrlTransform}
      >
        {prepared}
      </ReactMarkdown>
    </div>
  );
}
