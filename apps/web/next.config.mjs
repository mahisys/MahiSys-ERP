/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Self-contained server bundle for the Docker image (node server.js).
  output: 'standalone',
  experimental: { outputFileTracingRoot: new URL('../../', import.meta.url).pathname },
  poweredByHeader: false,
  transpilePackages: ['@mahisys/ui', '@mahisys/i18n'],
  eslint: { ignoreDuringBuilds: true },
};
export default nextConfig;
