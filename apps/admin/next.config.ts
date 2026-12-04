import type { NextConfig } from "next";

// A static site: every page runs in the browser and talks to Supabase with the public key.
// Row-level security and the database functions decide what an administrator may see and do,
// so the site can be hosted anywhere (Vercel, Netlify, Cloudflare Pages) without server secrets.
const config: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  poweredByHeader: false,
};

export default config;
