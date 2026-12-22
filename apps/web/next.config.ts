import type { NextConfig } from 'next';
import { varlockNextConfigPlugin } from '@varlock/nextjs-integration/plugin';

const nextConfig = {
  agentRules: false,
  transpilePackages: ['@health-coach/health-core']
} satisfies NextConfig;

export default varlockNextConfigPlugin()(nextConfig);
