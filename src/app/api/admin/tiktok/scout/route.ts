import { createTikTokScoutRouteHandlers } from "@/lib/watchtower/tiktok-scout-service";

const { GET, POST } = createTikTokScoutRouteHandlers();

export { GET, POST };
