import { useRef, useState } from "react";
import {
  Database,
  Download,
  FileJson,
  Gauge,
  Hand,
  HardDrive,
  Info,
  Keyboard,
  Palette,
  RefreshCcw,
  Server,
  Settings2,
  ShieldCheck,
  Sparkles,
  Timer,
  Upload,
  Volume2,
} from "lucide-react";
import type { SystemInfo } from "../lib/api";
import { ACCENTS, HOLD_MAX_MS, HOLD_MIN_MS, type AccentKey, type Settings } from "../hooks/useSettings";
import type { ToastFn } from "../lib/ui";

interface SettingsPageProps {
  settings: Settings;
  onChange: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  onReset: () => void;
  summary: { sessions: number; solves: number; videos: number };
  storageMode: "server" | "local";
  serverInfo: SystemInfo | null;
  online: boolean;
  onExportJson: () => void;
  onImport: (data: unknown) => Promise<void>;
  toast: ToastFn;
}

function ToggleRow({
  icon,
  title,
  desc,
  checked,
  onChange,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="toggle-row">
      <span className="toggle-icon">{icon}</span>
      <div className="toggle-text">
        <b>{title}</b>
        <span>{desc}</span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        className={`switch ${checked ? "on" : ""}`}
        onClick={() => onChange(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  );
}

export function SettingsPage({
  settings,
  onChange,
  onReset,
  summary,
  storageMode,
  serverInfo,
  online,
  onExportJson,
  onImport,
  toast,
}: SettingsPageProps) {
  const importRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);

  const handleFile = async (file: File) => {
    setImporting(true);
    try {
      const data = JSON.parse(await file.text());
      if (!data || typeof data !== "object" || (!Array.isArray(data.solves) && !Array.isArray(data.sessions))) {
        throw new Error("El archivo no parece un backup de TurnLab.");
      }
      await onImport(data);
      toast("success", "Backup importado", "Los datos nuevos se han fusionado correctamente.");
    } catch (err) {
      toast("error", "No se pudo importar", err instanceof Error ? err.message : "JSON no válido.");
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="page settings-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">
            <Settings2 size={13} /> Preferencias
          </div>
          <h1 className="page-title">Ajustes</h1>
          <p className="page-sub">Personaliza el timer, la apariencia y gestiona tus datos. Todo se guarda en este dispositivo.</p>
        </div>
        <div className="page-head-actions">
          <button
            className="btn ghost"
            onClick={() => {
              if (window.confirm("¿Restablecer todos los ajustes a sus valores por defecto?")) onReset();
            }}
          >
            <RefreshCcw size={15} /> Restablecer ajustes
          </button>
        </div>
      </header>

      <div className="settings-grid">
        <section className="card settings-card">
          <header className="card-head">
            <div className="card-head-icon">
              <Timer size={18} />
            </div>
            <div>
              <h3 className="card-title">Timer y entrenamiento</h3>
              <p className="card-sub">Cómo se comporta el cronómetro durante los solves</p>
            </div>
          </header>
          <div className="toggle-list">
            <ToggleRow
              icon={<Timer size={16} />}
              title="Inspección de 15 segundos"
              desc="Al pulsar Espacio arranca la cuenta atrás WCA. Pasados 15 s se aplica +2 y pasados 17 s DNF."
              checked={settings.inspection}
              onChange={(v) => onChange("inspection", v)}
            />
            <ToggleRow
              icon={<Hand size={16} />}
              title="Mantener pulsado para iniciar"
              desc="Estilo csTimer: mantén pulsado Espacio o el reloj hasta que se llene la barra y suelta para arrancar. Un toque corto no inicia."
              checked={settings.holdToStart}
              onChange={(v) => onChange("holdToStart", v)}
            />
            <div className={`toggle-row slider-row ${settings.holdToStart ? "" : "is-disabled"}`}>
              <span className="toggle-icon">
                <Gauge size={16} />
              </span>
              <div className="toggle-text">
                <b>
                  Sensibilidad de pulsación <span className="slider-value">{(settings.holdTimeMs / 1000).toFixed(1)} s</span>
                </b>
                <span>Cuánto hay que mantener pulsado antes de que el timer quede listo para arrancar al soltar.</span>
                <input
                  type="range"
                  className="settings-range"
                  min={HOLD_MIN_MS}
                  max={HOLD_MAX_MS}
                  step={50}
                  value={settings.holdTimeMs}
                  disabled={!settings.holdToStart}
                  aria-label="Tiempo de pulsación para iniciar el timer"
                  onChange={(e) => onChange("holdTimeMs", Number(e.target.value))}
                />
                <span className="slider-scale">
                  <i>Más sensible · 0.1 s</i>
                  <i>Más estable · 1.0 s</i>
                </span>
              </div>
            </div>
            <ToggleRow
              icon={<Volume2 size={16} />}
              title="Sonidos del timer"
              desc="Señales breves al iniciar la inspección, arrancar y detener el cronómetro."
              checked={settings.sound}
              onChange={(v) => onChange("sound", v)}
            />
            <ToggleRow
              icon={<Sparkles size={16} />}
              title="Nuevo scramble automático"
              desc="Genera un scramble nuevo al terminar cada solve para encadenar intentos sin tocar nada."
              checked={settings.autoNextScramble}
              onChange={(v) => onChange("autoNextScramble", v)}
            />
            <ToggleRow
              icon={<ShieldCheck size={16} />}
              title="Confirmar antes de borrar"
              desc="Pide confirmación extra al eliminar solves desde las tablas."
              checked={settings.confirmDelete}
              onChange={(v) => onChange("confirmDelete", v)}
            />
          </div>
        </section>

        <section className="card settings-card">
          <header className="card-head">
            <div className="card-head-icon">
              <Palette size={18} />
            </div>
            <div>
              <h3 className="card-title">Apariencia</h3>
              <p className="card-sub">Color de acento y vista del cubo 3D</p>
            </div>
          </header>
          <div className="accent-grid">
            {(Object.keys(ACCENTS) as AccentKey[]).map((key) => {
              const a = ACCENTS[key];
              const active = settings.accent === key;
              return (
                <button
                  key={key}
                  className={`accent-option ${active ? "on" : ""}`}
                  style={{ "--swatch": a.accent } as React.CSSProperties}
                  onClick={() => onChange("accent", key)}
                >
                  <span className="accent-swatch">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="accent-name">{a.label}</span>
                  {active && <span className="accent-check">Activo</span>}
                </button>
              );
            })}
          </div>
          <div className="toggle-list" style={{ marginTop: 14 }}>
            <ToggleRow
              icon={<Sparkles size={16} />}
              title="Rotación automática del cubo 3D"
              desc="El cubo gira suavemente cuando no estás resolviendo. Arrastra para orientarlo a tu gusto."
              checked={settings.autoRotate}
              onChange={(v) => onChange("autoRotate", v)}
            />
          </div>
        </section>

        <section className="card settings-card">
          <header className="card-head">
            <div className="card-head-icon">
              <Keyboard size={18} />
            </div>
            <div>
              <h3 className="card-title">Atajos de teclado</h3>
              <p className="card-sub">Activos en la pantalla de Solve</p>
            </div>
          </header>
          <div className="shortcut-list">
            <div className="shortcut-row">
              <span className="shortcut-keys">
                <kbd>Espacio</kbd>
              </span>
              <span>Iniciar inspección y solve (mantener pulsado y soltar) · detener el timer</span>
            </div>
            <div className="shortcut-row">
              <span className="shortcut-keys">
                <kbd>N</kbd>
              </span>
              <span>Generar un scramble nuevo</span>
            </div>
            <div className="shortcut-row">
              <span className="shortcut-keys">
                <kbd>2</kbd>
              </span>
              <span>Aplicar o quitar +2 al último solve</span>
            </div>
            <div className="shortcut-row">
              <span className="shortcut-keys">
                <kbd>D</kbd>
              </span>
              <span>Marcar o desmarcar DNF en el último solve</span>
            </div>
            <div className="shortcut-row">
              <span className="shortcut-keys">
                <kbd>Esc</kbd>
              </span>
              <span>Cerrar el modal o el selector de eventos</span>
            </div>
          </div>
          <p className="fine-print">Los atajos se desactivan mientras escribes en un campo de texto o tienes un diálogo abierto.</p>
        </section>

        <section className="card settings-card">
          <header className="card-head">
            <div className="card-head-icon">
              <Database size={18} />
            </div>
            <div>
              <h3 className="card-title">Datos y almacenamiento</h3>
              <p className="card-sub">Tus solves, sesiones y videos</p>
            </div>
          </header>
          <div className="storage-grid">
            <div className="storage-tile">
              <span>Sesiones</span>
              <b>{summary.sessions}</b>
            </div>
            <div className="storage-tile">
              <span>Solves</span>
              <b>{summary.solves}</b>
            </div>
            <div className="storage-tile">
              <span>Videos</span>
              <b>{summary.videos}</b>
            </div>
          </div>
          <div className={`storage-mode ${storageMode === "server" && online ? "ok" : "warn"}`}>
            {storageMode === "server" && online ? <Server size={17} /> : <HardDrive size={17} />}
            <div>
              <b>{storageMode === "server" && online ? "Sincronizado con el servidor local" : "Modo local (solo este navegador)"}</b>
              <span>
                {storageMode === "server" && online
                  ? "Los datos se guardan en data/db.json mediante la API de TurnLab. Los videos se almacenan en data/uploads."
                  : "El backend no está disponible: los solves se guardan en localStorage. Se subirán al servidor en cuanto vuelva la conexión."}
              </span>
            </div>
          </div>
          {serverInfo && (
            <div className="server-facts">
              <span>
                <Info size={12} /> Versión {serverInfo.version}
              </span>
              <span>HTTPS: {serverInfo.https ? "sí" : "no"}</span>
              <span>Puente serie: {serverInfo.serialAvailable ? "disponible" : "no disponible"}</span>
              <span>Salas activas: {serverInfo.rooms}</span>
            </div>
          )}
          <div className="data-actions">
            <button className="btn ghost" onClick={onExportJson}>
              <FileJson size={15} /> Exportar backup JSON
            </button>
            <button className="btn ghost" onClick={() => importRef.current?.click()} disabled={importing}>
              <Upload size={15} /> {importing ? "Importando…" : "Importar backup"}
            </button>
            <input
              ref={importRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
                e.target.value = "";
              }}
            />
          </div>
          <p className="fine-print">
            <Download size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
            El CSV de solves por sesión se exporta desde la pantalla de Sesiones. Los backups JSON incluyen sesiones, solves, videos (metadatos) y calibraciones.
          </p>
        </section>
      </div>
    </div>
  );
}
