<script type="module">
    import { db } from "./firebase-config.js";
    import {
        collection,
        doc,
        setDoc,
        deleteDoc,
        onSnapshot,
        writeBatch,
        serverTimestamp
    } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

    const COLECCION_REDI = "padron_redi";

    function normalizarMatricula(valor) {
        return String(valor || "").trim().toUpperCase().replace(/\//g, "-");
    }

    onSnapshot(collection(db, COLECCION_REDI), (snapshot) => {
        window.registrosRedi = snapshot.docs.map((d) => {
            const raw = d.data() || {};
            const { actualizadoEn, ...limpio } = raw;
            return {
                id: d.id,
                ...limpio,
                matricula: normalizarMatricula(limpio.matricula || d.id)
            };
        });

        if (typeof window.guardarCacheLocal === "function") {
            window.guardarCacheLocal(window.registrosRedi);
        }
        if (typeof window.refrescarVista === "function") {
            window.refrescarVista();
        }
    }, (err) => {
        console.error("Error leyendo padron_redi:", err);
        const msg = err?.code || err?.message || err;
        if (typeof window.actualizarBarraEstado === "function") {
            window.actualizarBarraEstado(100, `Error lectura: ${msg}`, "error");
        }
        if (typeof window.mostrarToast === "function") {
            window.mostrarToast("No se pudo sincronizar con Firestore.", true);
        }
    });

    const formIndividual = document.getElementById("formMatriculaIndividual");
    if (formIndividual) {
        formIndividual.addEventListener("submit", async (e) => {
            e.preventDefault();
            const matricula = normalizarMatricula(document.getElementById("inpMatricula")?.value);
            if (!matricula) {
                window.mostrarToast?.("Ingresa una matrícula válida.", true);
                return;
            }

            const payload = {
                matricula,
                nombreCompleto: String(document.getElementById("inpNombre")?.value || "").trim().toUpperCase(),
                curp: String(document.getElementById("inpCurp")?.value || "").trim().toUpperCase(),
                especialidad: String(document.getElementById("inpEspecialidad")?.value || "").trim().toUpperCase(),
                semestre: parseInt(document.getElementById("inpSemestre")?.value, 10) || 1,
                grupo: String(document.getElementById("inpGrupo")?.value || "A").trim().toUpperCase() || "A",
                turno: String(document.getElementById("inpTurno")?.value || "").trim().toUpperCase(),
                generacion: String(document.getElementById("inpGeneracion")?.value || "").trim().toUpperCase(),
                estatus: String(document.getElementById("inpEstatus")?.value || "INSCRITO").trim().toUpperCase(),
                actualizadoEn: serverTimestamp()
            };

            try {
                await setDoc(doc(db, COLECCION_REDI, matricula), payload, { merge: true });
                window.mostrarToast?.(`Matrícula ${matricula} guardada en REDI.`);
                e.target.reset();
            } catch (err) {
                console.error(err);
                window.mostrarToast?.(`Error al guardar: ${err?.code || err?.message || err}`, true);
            }
        });
    }

    window.eliminarMatricula = async function (matriculaRaw) {
        const matricula = normalizarMatricula(matriculaRaw);
        if (!matricula) return;
        if (!confirm(`¿Eliminar la matrícula ${matricula} del padrón REDI?`)) return;
        try {
            await deleteDoc(doc(db, COLECCION_REDI, matricula));
            window.mostrarToast?.(`Matrícula ${matricula} eliminada.`);
        } catch (err) {
            console.error(err);
            window.mostrarToast?.(`Error al eliminar: ${err?.code || err?.message || err}`, true);
        }
    };

    const btnImportar = document.getElementById("btnConfirmarImportacion");
    if (btnImportar) {
        btnImportar.addEventListener("click", async () => {
            const loteRaw = Array.isArray(window.lotePendienteImportar) ? window.lotePendienteImportar : [];
            const lote = loteRaw
                .map((a) => ({ ...a, matricula: normalizarMatricula(a?.matricula) }))
                .filter((a) => Boolean(a.matricula));

            if (lote.length === 0) {
                window.actualizarBarraEstado?.(100, "Error: No hay registros válidos en el lote para sincronizar.", "error");
                return;
            }

            btnImportar.disabled = true;
            window.actualizarBarraEstado?.(5, "Iniciando subida a Firebase...", "cargando");

            try {
                const tamLote = 200;
                const total = lote.length;

                for (let i = 0; i < total; i += tamLote) {
                    const bloque = lote.slice(i, i + tamLote);
                    const batch = writeBatch(db);

                    bloque.forEach((alumno) => {
                        const ref = doc(db, COLECCION_REDI, alumno.matricula);
                        batch.set(ref, {
                            ...alumno,
                            actualizadoEn: serverTimestamp()
                        }, { merge: true });
                    });

                    await batch.commit();
                    const subidos = Math.min(total, i + bloque.length);
                    const pct = Math.round((subidos / total) * 100);
                    window.actualizarBarraEstado?.(
                        pct,
                        `Subiendo registros (${subidos}/${total})...`,
                        pct >= 100 ? "ok" : "cargando"
                    );
                }

                window.actualizarBarraEstado?.(100, `100% — Subido correctamente (${total} matrículas).`, "ok");
                window.mostrarToast?.(`Se sincronizaron ${total} matrículas en REDI.`);
                window.lotePendienteImportar = [];
            } catch (err) {
                console.error("Error en importación masiva:", err);
                const msgError = err?.code || err?.message || "Error al subir el lote a Firebase.";
                window.actualizarBarraEstado?.(100, `Error: ${msgError}`, "error");
                window.mostrarToast?.(`Error: ${msgError}`, true);
            } finally {
                btnImportar.disabled = false;
            }
        });
    }
</script>
