import { createTikTokVerificationRouteHandlers } from "@/lib/watchtower/tiktok-scout-service";

const { POST, DELETE } = createTikTokVerificationRouteHandlers();

export { POST, DELETE };
