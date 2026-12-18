import "dotenv/config";
import app from "./api/index.ts";

const PORT = Number(process.env.PORT) || 5174;

app.listen(PORT, "0.0.0.0", () => {
  console.log(`[RootShala] API server running on http://localhost:${PORT}`);
});
