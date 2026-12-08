import { createContactHandler } from "./handler.ts";

Deno.serve(createContactHandler({ env: (name) => Deno.env.get(name) }));
