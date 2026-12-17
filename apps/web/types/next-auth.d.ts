import type { TeamGrant } from "@/lib/auth-config";

declare module "next-auth" {
  interface Session {
    teams: TeamGrant[];
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    teams?: TeamGrant[];
  }
}
