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

        onSnapshot(collection(db, COLECCION_REDI), (snapshot) => {
            window.registrosRedi = snapshot.docs.map(d => {
                const raw = d.data();
                const { actualizadoEn, ...limpio } = raw;
                return { id: d.id, ...limpio };
            });
            window.guardarCacheLocal(window.registrosRedi);
            window.refrescarVista();
        }, (err) => {
            console.error("Error leyendo padron_redi:", err);
            window.actualizarBarraEstado(100, `Error lectura: ${err?.code || err?.message || err}`, "error");
            window.mostrarToast("No se pudo sincronizar con Firestore.", true);
        });

        document.getElementById("formMatriculaIndividual").addEventListener("submit", async (e) => {
            e.preventDefault();
            const matricula = document.getElementById("inpMatricula").value.trim().toUpperCase();
            if (!matricula) return;

            const payload = {
                matricula,
                nombreCompleto: document.getElementById("inpNombre").value.trim().toUpperCase(),
                curp: document.getElementById("inpCurp").value.trim().toUpperCase(),
                especialidad: document.getElementById("inpEspecialidad").value.trim().toUpperCase(),
                semestre: parseInt(document.getElementById("inpSemestre").value, 10) || 1,
                grupo: document.getElementById("inpGrupo").value.trim().toUpperCase() || "A",
                turno: document.getElementById("inpTurno").value.trim().toUpperCase(),
                generacion: document.getElementById("inpGeneracion").value.trim().toUpperCase(),
                estatus: document.getElementById("inpEstatus").value.trim().toUpperCase(),
                actualizadoEn: serverTimestamp()
            };

            try {
                await setDoc(doc(db, COLECCION_REDI, matricula), payload, { merge: true });
                window.mostrarToast(`Matrícula ${matricula} guardada en REDI.`);
                e.target.reset();
            } catch (err) {
                console.error(err);
                window.mostrarToast(`Error al guardar: ${err?.code || err?.message || err}`, true);
            }
        });

        window.eliminarMatricula = async function (matricula) {
            if (!confirm(`¿Eliminar la matrícula ${matricula} del padrón REDI?`)) return;
            try {
                await deleteDoc(doc(db, COLECCION_REDI, matricula));
                window.mostrarToast(`Matrícula ${matricula} eliminada.`);
            } catch (err) {
                console.error(err);
                window.mostrarToast(`Error al eliminar: ${err?.code || err?.message || err}`, true);
            }
        };

        document.getElementById("btnConfirmarImportacion").addEventListener("click", async () => {
            const lote = window.lotePendienteImportar || [];
            if (lote.length === 0) {
                window.actualizarBarraEstado(100, "Error: No hay registros en el lote para sincronizar.", "error");
                return;
            }

            const btn = document.getElementById("btnConfirmarImportacion");
            btn.disabled = true;
            window.actualizarBarraEstado(5, "Iniciando subida a Firebase...", "cargando");

            try {
                const tamLote = 200;
                const total = lote.length;

                for (let i = 0; i < total; i += tamLote) {
                    const bloque = lote.slice(i, i + tamLote);
                    const batch = writeBatch(db);

                    bloque.forEach(alumno => {
                        const ref = doc(db, COLECCION_REDI, alumno.matricula);
                        batch.set(ref, {
                            ...alumno,
                            actualizadoEn: serverTimestamp()
                        }, { merge: true });
                    });

                    await batch.commit();
                    const subidos = Math.min(total, i + bloque.length);
                    const pct = Math.round((subidos / total) * 100);
                    window.actualizarBarraEstado(pct, `Subiendo registros (${subidos}/${total})...`, pct >= 100 ? "ok" : "cargando");
                }

                window.actualizarBarraEstado(100, `100% — Subido correctamente (${total} matrículas).`, "ok");
                window.mostrarToast(`Se sincronizaron ${total} matrículas en REDI.`);
                window.lotePendienteImportar = [];
            } catch (err) {
                console.error("Error en importación masiva:", err);
                const msgError = err?.code || err?.message || "Error al subir el lote a Firebase.";
                window.actualizarBarraEstado(100, `Error: ${msgError}`, "error");
                window.mostrarToast(`Error: ${msgError}`, true);
            } finally {
                btn.disabled = false;
            }
        });
    </script>
