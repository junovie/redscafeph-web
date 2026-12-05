import { createClient } from "@supabase/supabase-js";

// Publishable key: safe in the browser, the Worker checks every order with the service key.
export const supabase = createClient("https://psrtuqwrmnfqszazhnjx.supabase.co", "sb_publishable_HAbifDy6ZK9gYMizVaxl1A_h_vcazhu", {
  auth: { flowType: "pkce", persistSession: true, detectSessionInUrl: true, storageKey: "rc-store-auth" },
});

export const signInWithGoogle = () =>
  supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.href } });
