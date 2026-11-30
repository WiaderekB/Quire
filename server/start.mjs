import { createCloudServer } from "./app.mjs";

const { QUIRE_DATA_DIR, QUIRE_PUBLIC_URL, QUIRE_ADMIN_EMAIL, QUIRE_ADMIN_NAME, QUIRE_ADMIN_PASSWORD, PORT, HOST } = process.env;
const port = Number(PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be between 1 and 65535.");
const cloud = createCloudServer({
  directory: QUIRE_DATA_DIR ?? "./quire-cloud-data",
  publicUrl: QUIRE_PUBLIC_URL,
  admin: { email: QUIRE_ADMIN_EMAIL, name: QUIRE_ADMIN_NAME, password: QUIRE_ADMIN_PASSWORD },
});
cloud.server.listen(port, HOST ?? "127.0.0.1", () => console.log(`Quire Cloud listening on port ${port}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => {
  await cloud.close();
});
