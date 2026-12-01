/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@mahisys/ui', '@mahisys/i18n'],
  eslint: { ignoreDuringBuilds: true },
};
export default nextConfig;
