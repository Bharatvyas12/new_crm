import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: "https://new-crm-c339.onrender.com/api/v1/:path*",
      },
    ];
  },
};

export default nextConfig;
