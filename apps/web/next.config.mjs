/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Self-contained server bundle for the Docker image (node server.js).
  output: 'standalone',
  experimental: { outputFileTracingRoot: new URL('../../', import.meta.url).pathname },
  poweredByHeader: false,
  // Separate build folders let several dev servers run side by side (NEXT_DIST_DIR=.next-a).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  transpilePackages: ['@mahisys/ui', '@mahisys/i18n'],
  eslint: { ignoreDuringBuilds: true },
};
export default nextConfig;
