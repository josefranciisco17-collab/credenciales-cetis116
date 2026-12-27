// ============================================================================
// CETis 116 - Capa de compatibilidad Firestore -> Supabase
// ----------------------------------------------------------------------------
// Las páginas siguen usando la misma API que con Firestore
// (collection/doc/getDoc/getDocs/addDoc/setDoc/updateDoc/deleteDoc/query/
// where/limit/onSnapshot/writeBatch/increment/serverTimestamp y Auth con
// correo+contraseña), pero por debajo todo va a Supabase (Postgres + RLS +
// Realtime). Cada colección es una tabla {id text, data jsonb} y los campos
// del documento viven dentro de data con los mismos nombres.
//
// PASO OBLIGATORIO: pegar aquí los datos del proyecto Supabase
// (Dashboard > Project Settings > API). La anon key es pública por diseño:
// la seguridad la dan las políticas RLS de supabase/schema.sql.
// NUNCA pegar aquí la service_role key.
// ============================================================================
// Librería de Supabase guardada localmente: el CDN (jsdelivr) también
// puede venir bloqueado en datos móviles y la página quedaba en negro.
import "./supabase-lib.js";
const { createClient } = globalThis.supabase;

// Proxy por Netlify: algunas compañías bloquean *.supabase.co en datos
// móviles; el dominio de Netlify sí carga. El _redirects del sitio de
// registro reenvía /supabase/* al proyecto de Supabase.
const SUPABASE_URL = "https://registro-credenciales-provicionales.netlify.app/supabase";
const SUPABASE_ANON_KEY = "sb_publishable_tkHirE1EgZkqeGWeHnWWzQ_8sEQD3zh";       // <-- reemplazar

if (SUPABASE_URL.includes("TU-PROYECTO") || SUPABASE_ANON_KEY.startsWith("TU_")) {
  console.error(
    "[Supabase] Faltan SUPABASE_URL y SUPABASE_ANON_KEY en supabase-config.js. " +
    "Ver MIGRACION.md."
  );
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// `db` se mantiene por compatibilidad con el código existente
// (incluido getAuth(db.app) en login.html).
export const db = { supabase, app: supabase };

// ---------------------------------------------------------------------------
// Referencias
// ---------------------------------------------------------------------------
function generarId() {
  // IDs de 20 caracteres alfanuméricos, como los automáticos de Firestore,
  // para que los enlaces QR existentes sigan teniendo el mismo formato.
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const buf = new Uint8Array(20);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => chars[b % chars.length]).join("");
}

export function collection(_db, nombre) {
  return { tipo: "collection", tabla: nombre };
}

export function doc(...args) {
  // doc(db, "coleccion", "id") | doc(collectionRef) | doc(db, "coleccion")
  if (args.length === 1 && args[0]?.tipo === "collection") {
    return { tipo: "doc", tabla: args[0].tabla, id: generarId() };
  }
  const [, tabla, id] = args;
  return { tipo: "doc", tabla, id: id ? String(id) : generarId() };
}

export function query(ref, ...constraints) {
  return { ...ref, tipo: "query", constraints };
}

export function where(campo, operador, valor) {
  return { tipo: "where", campo, operador, valor };
}

export function limit(n) {
  return { tipo: "limit", n };
}

export function orderBy(campo, direccion = "asc") {
  return { tipo: "orderBy", campo, direccion };
}

// ---------------------------------------------------------------------------
// Sentinels de Firestore
// ---------------------------------------------------------------------------
export function increment(n) {
  return { __increment: n };
}

export function serverTimestamp() {
  // El código trata ultimaEmision como fecha (toDate() si existe, si no
  // new Date(valor)); un ISO string cumple ambas rutas al releer.
  return new Date().toISOString();
}

function limpiarDatos(datos) {
  // Quita undefined (Firestore los rechaza; aquí simplemente no se guardan)
  const out = {};
  for (const [k, v] of Object.entries(datos || {})) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function errorSupabase(error, contexto) {
  const err = new Error(error?.message || `Error de Supabase en ${contexto}`);
  err.code = error?.code || "supabase/error";
  return err;
}

// ---------------------------------------------------------------------------
// Snapshots con la misma forma que Firestore
// ---------------------------------------------------------------------------
function docSnapshot(tabla, id, data) {
  return {
    id,
    ref: { tipo: "doc", tabla, id },
    exists: () => data !== null && data !== undefined,
    data: () => (data ? { ...data } : undefined),
  };
}

function querySnapshot(tabla, filas) {
  const docs = filas.map((f) => docSnapshot(tabla, f.id, f.data));
  return {
    docs,
    empty: docs.length === 0,
    size: docs.length,
    forEach: (cb) => docs.forEach(cb),
  };
}

// ---------------------------------------------------------------------------
// Lecturas
// ---------------------------------------------------------------------------
export async function getDoc(ref) {
  const { data, error } = await supabase
    .from(ref.tabla)
    .select("id, data")
    .eq("id", ref.id)
    .maybeSingle();
  if (error) throw errorSupabase(error, `getDoc ${ref.tabla}/${ref.id}`);
  return docSnapshot(ref.tabla, ref.id, data ? data.data : null);
}

const OPERADORES = {
  "==": "eq", "!=": "neq", "<": "lt", "<=": "lte", ">": "gt", ">=": "gte",
};

export async function getDocs(ref) {
  const construir = () => {
    let q = supabase.from(ref.tabla).select("id, data");
    for (const c of ref.constraints || []) {
      if (c.tipo === "where") {
        const op = OPERADORES[c.operador];
        if (!op) throw new Error(`Operador where no soportado: ${c.operador}`);
        // Los campos viven en data jsonb; se comparan como texto, igual que
        // las consultas actuales (matricula, curp, estado: todos string).
        q = q.filter(`data->>${c.campo}`, op, String(c.valor));
      } else if (c.tipo === "orderBy") {
        q = q.order(`data->>${c.campo}`, { ascending: c.direccion !== "desc" });
      }
    }
    return q;
  };

  const limite = (ref.constraints || []).find((c) => c.tipo === "limit")?.n;
  if (limite) {
    const { data, error } = await construir().limit(limite);
    if (error) throw errorSupabase(error, `getDocs ${ref.tabla}`);
    return querySnapshot(ref.tabla, data || []);
  }

  // Sin límite se pagina: PostgREST devuelve máximo 1000 filas por consulta
  // y el padrón completo puede pasar de ahí.
  const filas = [];
  const PAGINA = 1000;
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await construir().range(desde, desde + PAGINA - 1);
    if (error) throw errorSupabase(error, `getDocs ${ref.tabla}`);
    filas.push(...(data || []));
    if (!data || data.length < PAGINA) break;
  }
  return querySnapshot(ref.tabla, filas);
}

// ---------------------------------------------------------------------------
// Escrituras
// ---------------------------------------------------------------------------
export async function addDoc(collectionRef, datos) {
  const id = generarId();
  const { error } = await supabase
    .from(collectionRef.tabla)
    .insert({ id, data: limpiarDatos(datos) });
  if (error) throw errorSupabase(error, `addDoc ${collectionRef.tabla}`);
  return { tipo: "doc", tabla: collectionRef.tabla, id };
}

export async function setDoc(ref, datos, opciones = {}) {
  const limpios = limpiarDatos(datos);
  if (opciones.merge) {
    const { error } = await supabase.rpc("merge_doc", {
      p_tabla: ref.tabla, p_id: ref.id, p_data: limpios,
    });
    if (error) throw errorSupabase(error, `setDoc merge ${ref.tabla}/${ref.id}`);
    return;
  }
  const { error } = await supabase
    .from(ref.tabla)
    .upsert({ id: ref.id, data: limpios }, { onConflict: "id" });
  if (error) throw errorSupabase(error, `setDoc ${ref.tabla}/${ref.id}`);
}

export async function updateDoc(ref, datos) {
  const { data, error } = await supabase.rpc("update_doc", {
    p_tabla: ref.tabla, p_id: ref.id, p_data: limpiarDatos(datos),
  });
  if (error) throw errorSupabase(error, `updateDoc ${ref.tabla}/${ref.id}`);
  if (data === false) {
    const err = new Error(`No existe el documento ${ref.tabla}/${ref.id}`);
    err.code = "not-found";
    throw err;
  }
}

export async function deleteDoc(ref) {
  const { error } = await supabase.from(ref.tabla).delete().eq("id", ref.id);
  if (error) throw errorSupabase(error, `deleteDoc ${ref.tabla}/${ref.id}`);
}

export function writeBatch(_db) {
  const ops = [];
  return {
    set(ref, datos, opciones = {}) {
      ops.push({
        op: "set", tabla: ref.tabla, id: ref.id,
        data: limpiarDatos(datos), merge: Boolean(opciones.merge),
      });
    },
    update(ref, datos) {
      ops.push({ op: "update", tabla: ref.tabla, id: ref.id, data: limpiarDatos(datos) });
    },
    delete(ref) {
      ops.push({ op: "delete", tabla: ref.tabla, id: ref.id });
    },
    async commit() {
      // Lote atómico en Postgres vía RPC aplicar_lote (ver schema.sql).
      // Se parte en bloques de 250 igual que hacía el código con Firestore.
      for (let i = 0; i < ops.length; i += 250) {
        const { error } = await supabase.rpc("aplicar_lote", {
          p_ops: ops.slice(i, i + 250),
        });
        if (error) throw errorSupabase(error, "writeBatch.commit");
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Realtime (onSnapshot de colección completa, como lo usa index.html)
// ---------------------------------------------------------------------------
export function onSnapshot(ref, onNext, onError) {
  let cancelado = false;
  let timer = null;

  const emitir = async () => {
    try {
      const snap = await getDocs(ref);
      if (!cancelado) onNext(snap);
    } catch (err) {
      if (!cancelado && onError) onError(err);
    }
  };

  emitir();

  const canal = supabase
    .channel(`rt-${ref.tabla}-${Math.random().toString(36).slice(2)}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: ref.tabla },
      () => {
        // Se re-lee la colección completa (mismo resultado que el snapshot
        // de Firestore) con un pequeño debounce para ráfagas de cambios.
        clearTimeout(timer);
        timer = setTimeout(emitir, 250);
      }
    )
    .subscribe((status, err) => {
      if (status === "CHANNEL_ERROR" && !cancelado && !timer) {
        // Sin Realtime (p. ej. a través del proxy de Netlify): se
        // actualiza por sondeo cada 15 segundos en vez de fallar.
        timer = setInterval(emitir, 15000);
      }
    });

  return () => {
    cancelado = true;
    clearTimeout(timer);
    clearInterval(timer);
    supabase.removeChannel(canal);
  };
}

// ---------------------------------------------------------------------------
// Auth (correo + contraseña), misma forma que Firebase Auth en login.html
// ---------------------------------------------------------------------------
export function getAuth(_app) {
  return supabase.auth;
}

function mapearUsuario(user) {
  return user ? { uid: user.id, email: user.email } : null;
}

function errorAuth(error) {
  const err = new Error(error?.message || "Error de autenticación");
  const msg = (error?.message || "").toLowerCase();
  err.code = msg.includes("already registered") || msg.includes("already exists")
    ? "auth/email-already-in-use"
    : msg.includes("invalid login credentials")
      ? "auth/invalid-credential"
      : "auth/error";
  return err;
}

export async function signInWithEmailAndPassword(_auth, email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw errorAuth(error);
  return { user: mapearUsuario(data.user) };
}

export async function createUserWithEmailAndPassword(_auth, email, password) {
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) throw errorAuth(error);
  // Si el proyecto tiene confirmación por correo activada, data.session será
  // null y el registro en usuarios_sistema fallará por RLS. Ver MIGRACION.md:
  // desactivar "Confirm email" o confirmar las cuentas a mano.
  return { user: mapearUsuario(data.user) };
}

export async function signOut(_auth) {
  const { error } = await supabase.auth.signOut();
  if (error) throw errorAuth(error);
}
