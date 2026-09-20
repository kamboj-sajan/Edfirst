import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  // The shared domain package ships as compiled ESM inside the monorepo.
  transpilePackages: ['@edfirst/core'],
  async rewrites() {
    // Lets the browser reach the API from this origin during development, so
    // the session cookie works without cross-site configuration.
    const api = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
    return [{ source: '/api/:path*', destination: `${api}/:path*` }];
  },
};

export default config;
