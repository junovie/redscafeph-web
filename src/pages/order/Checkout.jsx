import { useEffect, useState } from "react";
import { ArrowLeft, LocateFixed, Minus, Plus } from "lucide-react";
import { api, peso, shrinkImage } from "@/lib/store";
import { AREA_LABEL, COD_MAX, codAllowed, deliveryQuote } from "@/lib/delivery";
import { ID_KINDS, MAX_IDS, discountBase, idDiscount } from "@/lib/discount";
import MapPin from "@/pages/order/MapPin";
import { signInWithGoogle, supabase } from "@/lib/auth";

export default function Checkout({ store, menu, lines, setQty, mapsKey, location, locating, requestLocation, onBack, onPlaced }) {
  const [fulfillment, setFulfillment] = useState(store.allow_delivery ? "delivery" : "pickup");
  const [form, setForm] = useState(() => JSON.parse(localStorage.getItem("rc-customer") || "{}"));
  const [payment, setPayment] = useState("");
  const [proof, setProof] = useState(null);
  const [proofTotal, setProofTotal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pin, setPin] = useState(location);
  const [discountKind, setDiscountKind] = useState("");
  const [idPhotos, setIdPhotos] = useState([]);
  const [session, setSession] = useState(undefined);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  const account = session?.user;
  useEffect(() => {
    const googleName = account?.user_metadata?.full_name || account?.user_metadata?.name;
    if (googleName) setForm((f) => (f.name ? f : { ...f, name: googleName }));
  }, [account]);
  const signIn = async () => {
    setError("");
    const { error: e } = await signInWithGoogle();
    if (e) setError(e.message);
  };
  useEffect(() => {
    if (location) setPin(location);
  }, [location]);

  const subtotal = lines.reduce((s, l) => s + l.unit_price * l.quantity, 0);
  const [quote, setQuote] = useState(null);
  const quoting = fulfillment === "delivery" && !!pin && !quote;
  useEffect(() => {
    setQuote(null);
    if (fulfillment !== "delivery" || !pin) return;
    let live = true;
    const t = setTimeout(() => {
      api("/api/store/delivery-quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ store_id: store.id, latitude: pin.lat, longitude: pin.lng }),
      })
        .catch(() => deliveryQuote({ latitude: store.latitude, longitude: store.longitude }, pin.lat, pin.lng))
        .then((q) => live && setQuote(q));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [fulfillment, pin, store.id, store.latitude, store.longitude]);
  const tooFar = !!quote?.tooFar;
  const intercity = !!quote?.intercity;
  const fee = quote && !tooFar ? quote.fee : 0;
  const rules = menu?.id_discounts || {};
  const rule = discountKind ? rules[discountKind] : null;
  const discount =
    rule && idPhotos.length
      ? idDiscount(
          lines.map((l) => {
            const p = menu.products.find((x) => x.id === l.product_id);
            return { product_id: l.product_id, category_id: p?.category_id, kind: p?.kind, quantity: l.quantity, discount_base: discountBase(l.unit_price, l.modifiers, menu.modifiers) };
          }),
          rule,
          idPhotos.length,
        )
      : null;
  const discountAmount = discount?.total || 0;
  const total = Math.round((subtotal - discountAmount + fee) * 100) / 100;
  const codOk = codAllowed(total) && !intercity;
  const pay = payment === "cod" && !codOk ? "" : payment;

  const pickProof = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setProof(await shrinkImage(file));
      setProofTotal(total);
      setError("");
    } catch (err) {
      setError(err.message);
    }
  };

  const pickId = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const photo = await shrinkImage(file, 1200);
      setIdPhotos((p) => [...p, photo].slice(0, MAX_IDS));
      setError("");
    } catch (err) {
      setError(err.message);
    }
  };

  const place = async () => {
    setError("");
    if (!session) return setError("Please sign in with Google to place your order.");
    if (fulfillment === "delivery" && !pin) return setError("Turn on your location and set your pin so we know where to deliver.");
    if (!pay) return setError("Please choose how you'll pay.");
    if (discountKind && !idPhotos.length) return setError("Please upload a photo of each ID, or choose No discount.");
    if (discountKind && !discountAmount) return setError(`None of your items get the ${ID_KINDS[discountKind]} discount. Choose No discount to continue.`);
    if (pay === "qrph" && !proof) return setError("Please upload your GCash payment screenshot.");
    if (pay === "qrph" && proofTotal !== total) return setError(`Your total changed to ${peso(total)} after you uploaded a receipt for ${peso(proofTotal)}. Upload a receipt for ${peso(total)}, or change your order back.`);
    setBusy(true);
    try {
      const { name, phone, address, address_notes } = form;
      localStorage.setItem("rc-customer", JSON.stringify({ name, phone, address, address_notes }));
      const res = await api("/api/store/orders", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          store_id: store.id,
          fulfillment,
          name,
          phone,
          address,
          address_notes,
          latitude: fulfillment === "delivery" ? pin?.lat : null,
          longitude: fulfillment === "delivery" ? pin?.lng : null,
          notes: form.notes,
          payment_method: pay,
          payment_reference: form.payment_reference,
          payment_proof: pay === "qrph" ? proof : undefined,
          discount_kind: discountKind || undefined,
          id_photos: discountKind ? idPhotos : undefined,
          items: lines.map((l) => ({ product_id: l.product_id, recipe_id: l.recipe_id, modifiers: l.modifiers, quantity: l.quantity, note: l.note })),
          expected_total: total,
          expected_fee: fulfillment === "delivery" ? fee : undefined,
          website: form.website,
        }),
      });
      if (res.pay_url) {
        onPlaced(res.token, true);
        window.location.assign(res.pay_url);
        return;
      }
      onPlaced(res.token);
    } catch (err) {
      if (err.data?.delivery_quote) setQuote(err.data.delivery_quote);
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <section className="container-page max-w-2xl py-10">
      <button onClick={onBack} className="mb-6 inline-flex items-center gap-2 text-sm text-paper/70 hover:text-paper">
        <ArrowLeft className="h-4 w-4" /> Back to menu
      </button>
      <h1 className="section-title text-4xl sm:text-5xl">Checkout</h1>
      <p className="mt-2 text-paper/60">From {store.name}</p>

      <div className="mt-8 grid grid-cols-2 border border-white/15">
        {["delivery", "pickup"].map((f) => (
          <button
            key={f}
            disabled={f === "delivery" && !store.allow_delivery}
            onClick={() => setFulfillment(f)}
            className={`py-3 font-display text-sm uppercase tracking-[0.2em] disabled:opacity-40 ${fulfillment === f ? "bg-red-brand text-white" : "text-paper/70"}`}
          >
            {f}
          </button>
        ))}
      </div>

      <Block title="Your order">
        <ul className="space-y-3">
          {lines.map((l) => (
            <li key={l.key} className="flex items-start gap-3 text-sm">
              <div className="flex items-center border border-white/15">
                <button className="p-1.5" onClick={() => setQty(l.key, l.quantity - 1)} aria-label="Less"><Minus className="h-3 w-3" /></button>
                <span className="w-6 text-center tabular-nums">{l.quantity}</span>
                <button className="p-1.5" onClick={() => setQty(l.key, l.quantity + 1)} aria-label="More"><Plus className="h-3 w-3" /></button>
              </div>
              <span className="flex-1">
                {l.name}
                {[l.option_name, ...l.labels].filter(Boolean).length > 0 && <span className="block text-paper/50">{[l.option_name, ...l.labels].filter(Boolean).join(", ")}</span>}
                {l.note && <span className="block italic text-paper/50">“{l.note}”</span>}
              </span>
              <span className="tabular-nums">{peso(l.unit_price * l.quantity)}</span>
            </li>
          ))}
        </ul>
      </Block>

      {fulfillment === "delivery" && (
        <Block title="Deliver to">
          <button onClick={requestLocation} className="btn-outline w-full gap-2 px-4" disabled={locating}>
            <LocateFixed className="h-4 w-4" /> {locating ? "Finding you…" : location ? "Update my location" : "Use my current location"}
          </button>
          {!location && !locating && (
            <p className="mt-3 text-sm text-paper/70">For delivery, turn on location services for this site, then tap the button above. Without it you can still choose pickup.</p>
          )}
          {location && <MapPin mapsKey={mapsKey} pin={pin} onPin={setPin} />}
          {quoting && <p className="mt-3 text-sm text-paper/70">Checking the road distance…</p>}
          {quote && (
            <p className={`mt-3 text-sm ${tooFar ? "text-red-brand" : "text-paper/70"}`}>
              {tooFar
                ? `Your pin is about ${quote.km} km away, too far for ${store.name}. Try another store or pickup.`
                : intercity
                  ? `Your pin is outside ${AREA_LABEL.cebu_city} and ${AREA_LABEL.mandaue}, about ${quote.km} km from ${store.name}. Delivery fee ${peso(fee)}, paid online or by QR.`
                  : `About ${quote.km} km from ${store.name}. Delivery fee ${peso(fee)}.`}
            </p>
          )}
          <p className="mt-2 text-xs text-paper/50">Our own rider brings your order. The whole delivery fee goes to the rider.</p>
          <div className="mt-4 space-y-4">
            <Field label="Address" value={form.address} onChange={set("address")} placeholder="House/unit no., street, barangay" max={300} />
            <Field label="Landmark or notes for the rider" value={form.address_notes} onChange={set("address_notes")} placeholder="Optional" max={200} />
          </div>
        </Block>
      )}
      {fulfillment === "pickup" && (
        <Block title="Pick up at">
          <p>{store.name}</p>
          <p className="text-sm text-paper/60">{store.address}</p>
        </Block>
      )}

      <Block title="Your account">
        {session === undefined ? (
          <p className="text-sm text-paper/60">Checking your account…</p>
        ) : account ? (
          <div className="flex items-center justify-between gap-3 border border-white/10 p-4 text-sm">
            <span>
              Signed in as <span className="text-cream">{account.email}</span>
              <span className="block text-paper/60">This is your Red&apos;s loyalty account. Points from this order go here.</span>
            </span>
            <button type="button" onClick={() => supabase.auth.signOut()} className="shrink-0 text-paper/60 underline">
              Sign out
            </button>
          </div>
        ) : (
          <div className="border border-white/10 p-4 text-sm text-paper/70">
            <p>Sign in to order. Your account is also your Red&apos;s loyalty account, so you earn points on every order. Already a member? Use the same Google email and your points carry over.</p>
            <button type="button" onClick={signIn} className="btn-solid mt-4 w-full">
              Continue with Google
            </button>
          </div>
        )}
      </Block>

      <Block title="Your details">
        <div className="space-y-4">
          <Field label="Name" value={form.name} onChange={set("name")} max={60} autoComplete="name" />
          <Field label="Mobile number" value={form.phone} onChange={set("phone")} placeholder="0917 123 4567" type="tel" autoComplete="tel" max={16} />
          <Field label="Notes for the store" value={form.notes} onChange={set("notes")} placeholder="Optional" max={300} />
          <input className="hidden" tabIndex={-1} autoComplete="off" value={form.website || ""} onChange={set("website")} aria-hidden="true" />
        </div>
      </Block>

      {Object.keys(rules).length > 0 && (
        <Block title="Senior, PWD or student discount">
          <div className="space-y-2">
            <PayOption id="" active={!discountKind} onClick={setDiscountKind} label="No discount" />
            {Object.keys(ID_KINDS)
              .filter((k) => rules[k])
              .map((k) => (
                <PayOption key={k} id={k} active={discountKind === k} onClick={setDiscountKind} label={ID_KINDS[k]} hint={`${rules[k].percent}% off`} />
              ))}
          </div>
          {rule && (
            <div className="mt-4 border border-white/10 p-4 text-sm text-paper/70">
              <p>Each ID gets {rule.percent}% off 1 food and 1 drink (the most expensive of each). Upload a clear photo of each ID, front side, one per person.</p>
              <p className="mt-2">The store checks the IDs before accepting. If an ID isn&apos;t valid, the order is cancelled and we&apos;ll text you why.</p>
              <div className="mt-4 flex flex-wrap gap-3">
                {idPhotos.map((src, i) => (
                  <div key={i} className="relative">
                    <img src={src} alt={`ID ${i + 1}`} className="h-20 w-28 object-cover" />
                    <button type="button" onClick={() => setIdPhotos((p) => p.filter((_, j) => j !== i))} className="absolute right-0 top-0 bg-black/70 px-1.5 text-xs" aria-label={`Remove ID ${i + 1}`}>
                      ✕
                    </button>
                  </div>
                ))}
              </div>
              {idPhotos.length < MAX_IDS && (
                <label className="btn-outline mt-4 w-full cursor-pointer px-4">
                  {idPhotos.length ? "Add another ID" : "Upload ID photo"}
                  <input type="file" accept="image/*" className="hidden" onChange={pickId} />
                </label>
              )}
              {idPhotos.length > 0 && (
                <p className="mt-3">
                  {discountAmount > 0
                    ? `${idPhotos.length} ID${idPhotos.length > 1 ? "s" : ""}: you save ${peso(discountAmount)}.`
                    : `None of your items get the ${ID_KINDS[discountKind]} discount.`}
                </p>
              )}
            </div>
          )}
        </Block>
      )}


      <Block title="Payment">
        <div className="space-y-2">
          <PayOption id="cod" active={pay === "cod"} onClick={setPayment} disabled={!codOk} label={fulfillment === "delivery" ? "Cash on delivery" : "Cash on pickup"} hint={codOk ? "" : intercity ? `Only inside ${AREA_LABEL.cebu_city} and ${AREA_LABEL.mandaue}` : `Only for orders of ${peso(COD_MAX)} or less`} />
          <PayOption id="maya_qr" active={pay === "maya_qr"} onClick={setPayment} disabled={!store.online_pay} label="QR Ph (any bank or e-wallet)" hint={store.online_pay ? "Scan a QR made for your exact total. Confirmed right away" : "Not available at this store yet"} />
          <PayOption id="qrph" active={pay === "qrph"} onClick={setPayment} disabled={!store.qrph_image_url} label="GCash QR" hint={store.qrph_image_url ? "Scan our GCash QR, then upload your receipt" : "Not available at this store yet"} />
          <PayOption id="maya" active={pay === "maya"} onClick={setPayment} disabled={!store.online_pay} label="Pay online: card, Maya or e-wallet" hint={store.online_pay ? "On Maya's secure page" : "Not available at this store yet"} />
        </div>
        {pay === "qrph" && (
          <div className="mt-5 border border-white/10 p-4">
            <p className="text-sm text-paper/70">Pay exactly <span className="font-display text-cream">{peso(total)}</span> to this QR code, then upload a screenshot of the receipt.</p>
            <img src={store.qrph_image_url} alt={`${store.name} GCash QR code`} className="mx-auto mt-4 w-full max-w-xs bg-white p-2" />
            <a href={store.qrph_image_url} download className="mt-2 block text-center text-xs text-paper/60 underline">Save QR image</a>
            <label className="btn-outline mt-4 w-full cursor-pointer px-4">
              {proof ? "Change screenshot" : "Upload payment screenshot"}
              <input type="file" accept="image/*" className="hidden" onChange={pickProof} />
            </label>
            {proof && <img src={proof} alt="Your payment screenshot" className="mx-auto mt-3 max-h-60" />}
            {proof && proofTotal !== total && <p className="mt-2 text-sm text-red-300">This receipt was for {peso(proofTotal)}, but your total is now {peso(total)}.</p>}
            <div className="mt-4">
              <Field label="Reference no." value={form.payment_reference} onChange={set("payment_reference")} placeholder="Optional" max={40} />
            </div>
          </div>
        )}
      </Block>

      <div className="mt-8 space-y-1 border-t border-white/10 pt-5 text-sm">
        <Row label="Subtotal" value={peso(subtotal)} />
        {discountAmount > 0 && <Row label={`${ID_KINDS[discountKind]} discount`} value={`−${peso(discountAmount)}`} />}
        {fulfillment === "delivery" && <Row label="Delivery fee" value={!pin ? "Set your pin" : quoting ? "Checking…" : peso(fee)} />}
        <Row label="Total" value={peso(total)} strong />
      </div>
      {error && <p className="mt-4 text-sm text-red-brand">{error}</p>}
      <button className="btn-solid mt-6 w-full" onClick={place} disabled={busy || !account || tooFar || quoting || !lines.length || (fulfillment === "delivery" && !pin)}>
        {busy ? "Placing order…" : account ? `Place order · ${peso(total)}` : "Sign in to place your order"}
      </button>
    </section>
  );
}

const Block = ({ title, children }) => (
  <div className="mt-8">
    <h2 className="mb-4 font-display text-sm uppercase tracking-[0.2em] text-cream">{title}</h2>
    {children}
  </div>
);

const Field = ({ label, max, ...props }) => (
  <label className="block">
    <span className="label">{label}</span>
    <input className="field" maxLength={max} {...props} value={props.value || ""} />
  </label>
);

const PayOption = ({ id, active, onClick, disabled, label, hint }) => (
  <button
    type="button"
    disabled={disabled}
    onClick={() => onClick?.(id)}
    className={`flex w-full items-center gap-3 border px-4 py-3 text-left disabled:opacity-40 ${active ? "border-red-brand bg-red-brand/10" : "border-white/10"}`}
  >
    <span className={`h-4 w-4 shrink-0 rounded-full border ${active ? "border-red-brand bg-red-brand" : "border-white/40"}`} />
    <span className="flex-1">{label}</span>
    {hint && <span className="text-xs text-paper/50">{hint}</span>}
  </button>
);

const Row = ({ label, value, strong }) => (
  <div className={`flex justify-between ${strong ? "font-display text-lg text-cream" : "text-paper/70"}`}>
    <span>{label}</span>
    <span className="tabular-nums">{value}</span>
  </div>
);
