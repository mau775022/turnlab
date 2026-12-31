import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  ArrowRight,
  BatteryCharging,
  Bluetooth,
  Cable,
  Camera,
  Check,
  CircleHelp,
  Copy,
  Cpu,
  Globe2,
  KeyRound,
  Loader2,
  MonitorSmartphone,
  Plug,
  PlugZap,
  Radio,
  RefreshCw,
  Router,
  ShieldCheck,
  Smartphone,
  Unplug,
  Usb,
  Users,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { ConnectionsApi } from "../hooks/useConnections";
import type { RoomApi, RoomRole } from "../hooks/useRoom";
import { getRoomCode } from "../lib/api";
import { roomInviteLink } from "../lib/bridge";
import { preloadSmartCube } from "../lib/smartcube";
import type { ToastFn } from "../lib/ui";
import { MobileCamera } from "../components/MobileCamera";

interface ConnectPageProps {
  connections: ConnectionsApi;
  room: RoomApi;
  onGoSolve: () => void;
  toast: ToastFn;
}

const BAUD_RATES = [115200, 9600, 57600, 230400, 921600];

const ROOM_KEY = "turnlab.room.v1";
const ROOM_ROLE_KEY = "turnlab.room.role.v1";

export function ConnectPage({ connections, room, onGoSolve, toast }: ConnectPageProps) {
  const { bluetooth, webSerial, serverSerial, lastSignal } = connections;

  /* ---------------- Room state ---------------- */
  const [roomInput, setRoomInput] = useState(() => {
    try {
      const saved = localStorage.getItem(ROOM_KEY);
      if (saved) return saved;
    } catch {
      /* ignore */
    }
    return getRoomCode();
  });
  const [role, setRole] = useState<RoomRole>(() => {
    try {
      const saved = localStorage.getItem(ROOM_ROLE_KEY);
      if (saved === "viewer" || saved === "source" || saved === "camera") return saved;
    } catch {
      /* ignore */
    }
    return /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? "camera" : "source";
  });
  const [name, setName] = useState(room.deviceName);

  useEffect(() => {
    try {
      localStorage.setItem(ROOM_KEY, roomInput);
      localStorage.setItem(ROOM_ROLE_KEY, role);
    } catch {
      /* ignore */
    }
  }, [roomInput, role]);

  const joined = room.status !== "idle" && room.role !== null;
  const roomOpen = room.status === "open";
  const autoJoinRef = useRef(false);
  const [qrData, setQrData] = useState("");

  /* Deep link: ?room=CODE&role=camera#/connect joins automatically (used by the QR / invite link). */
  useEffect(() => {
    if (autoJoinRef.current) return;
    autoJoinRef.current = true;
    let params: URLSearchParams;
    try {
      params = new URLSearchParams(window.location.search);
    } catch {
      return;
    }
    const rawRoom = params.get("room");
    if (!rawRoom) return;
    const clean = rawRoom.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
    if (!clean) return;
    const rawRole = params.get("role");
    const nextRole: RoomRole = rawRole === "camera" || rawRole === "viewer" || rawRole === "source" ? rawRole : role;
    setRoomInput(clean);
    setRole(nextRole);
    room.join(clean, nextRole, name.trim() || undefined);
    toast(
      "info",
      `Conectando a la sala ${clean}…`,
      nextRole === "camera" ? "Modo cámara: activa la cámara del móvil al conectar." : nextRole === "viewer" ? "Modo espectador." : "Modo fuente: tu timer se compartirá.",
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inviteCameraLink = room.roomCode ? roomInviteLink(room.roomCode, "camera") : "";
  useEffect(() => {
    let alive = true;
    if (!roomOpen || room.role !== "source" || !inviteCameraLink) {
      setQrData("");
      return;
    }
    QRCode.toDataURL(inviteCameraLink, { width: 200, margin: 1, color: { dark: "#0b0f14", light: "#ffffff" } })
      .then((url) => {
        if (alive) setQrData(url);
      })
      .catch(() => {
        if (alive) setQrData("");
      });
    return () => {
      alive = false;
    };
  }, [roomOpen, room.role, inviteCameraLink]);

  const copyInvite = async (inviteRole: RoomRole) => {
    const link = roomInviteLink(room.roomCode, inviteRole);
    try {
      await navigator.clipboard.writeText(link);
      toast("success", "Enlace copiado", inviteRole === "camera" ? "Ábrelo en el móvil para usarlo como cámara." : "Ábrelo en otro dispositivo para ver la sala.");
    } catch {
      toast("error", "No se pudo copiar", link);
    }
  };

  /* ---------------- Web Serial state ---------------- */
  const [baud, setBaud] = useState(115200);
  const serialConnected = webSerial.status === "connected";

  /* ---------------- Server serial state ---------------- */
  const [portPath, setPortPath] = useState("");
  const [serverBaud, setServerBaud] = useState(115200);

  useEffect(() => {
    if (serverSerial.isOpen) return;
    if (!portPath && serverSerial.ports.length > 0) setPortPath(serverSerial.ports[0].path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverSerial.ports]);

  const copyRoom = async () => {
    try {
      await navigator.clipboard.writeText(roomInput);
      toast("success", "Código de sala copiado", roomInput);
    } catch {
      toast("error", "No se pudo copiar");
    }
  };

  const joinRoom = () => {
    if (!roomInput.trim()) {
      toast("error", "Introduce un código de sala");
      return;
    }
    room.join(roomInput, role, name.trim() || undefined);
    toast("info", `Conectando a la sala ${roomInput.toUpperCase()}…`, role === "source" ? "Tu timer se compartirá con los espectadores." : "Recibirás el solve en directo.");
  };

  const activeSummary = useMemo(() => {
    const parts: string[] = [];
    if (bluetooth.status === "connected") parts.push(`Bluetooth: ${bluetooth.name || "cubo"}`);
    if (webSerial.status === "connected") parts.push(`USB directo: ${webSerial.baud} baud`);
    if (serverSerial.isOpen) parts.push(`Puente serie: ${serverSerial.path} → ${serverSerial.room}`);
    return parts;
  }, [bluetooth, webSerial, serverSerial]);

  return (
    <div className="page connect-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">
            <PlugZap size={13} /> Dispositivos y puentes
          </div>
          <h1 className="page-title">Conectar</h1>
          <p className="page-sub">
            Empareja un cubo inteligente por Bluetooth, conecta por USB o comparte tu sesión en directo entre ordenador y móvil.
          </p>
        </div>
        <div className="page-head-actions">
          <button className="btn primary" onClick={onGoSolve}>
            Ir al timer <ArrowRight size={15} />
          </button>
        </div>
      </header>

      {activeSummary.length > 0 && (
        <div className="active-connections">
          {activeSummary.map((t) => (
            <span key={t} className="active-pill">
              <span className="status-dot on" /> {t}
            </span>
          ))}
        </div>
      )}

      {room.role === "camera" && <MobileCamera room={room} />}

      <div className="connect-grid">
        {/* ---------------- Bluetooth ---------------- */}
        <section className={`card conn-card ${bluetooth.status === "connected" ? "is-connected" : ""}`}>
          <header className="conn-head">
            <span className="conn-icon ble">
              <Bluetooth size={20} />
            </span>
            <div>
              <h2>Cubo inteligente · Bluetooth</h2>
              <p>Directo al navegador, sin cables. Funciona en móvil Android y en ordenador.</p>
            </div>
            <span className={`conn-badge ${bluetooth.status}`}>
              {bluetooth.status === "connected" ? "Conectado" : bluetooth.status === "connecting" ? "Buscando…" : "Desconectado"}
            </span>
          </header>

          <div className="conn-body">
            {bluetooth.status === "connected" ? (
              <div className="device-panel">
                <div className="device-orb">
                  <span className="orb-ring" />
                  <span className="orb-ring d2" />
                  <span className="orb-core">
                    <Bluetooth size={22} />
                  </span>
                </div>
                <div className="device-info">
                  <b>{bluetooth.name || "Cubo inteligente"}</b>
                  <span>Transmitiendo cada giro en tiempo real</span>
                  <div className="device-tags">
                    <span className="tag ok">
                      <Check size={12} /> Emparejado
                    </span>
                    {bluetooth.battery !== null && bluetooth.battery !== undefined && (
                      <span className="tag">
                        <BatteryCharging size={12} /> {Math.round(bluetooth.battery * 100)}%
                      </span>
                    )}
                    {lastSignal?.source === "Bluetooth" && (
                      <span className="tag mono">
                        último giro: <b>{lastSignal.move}</b>
                      </span>
                    )}
                  </div>
                </div>
                <button className="btn danger-ghost" onClick={bluetooth.disconnect}>
                  <Unplug size={15} /> Desconectar
                </button>
              </div>
            ) : (
              <div className="conn-empty">
                <p>
                  Enciende el cubo (suele activarse al girar una cara) y pulsa conectar. Se abrirá el selector de Bluetooth del sistema.
                </p>
                <div className="cube-brands">
                  {["GAN 12 / 14 / i Carry", "MoYu AI / Weilong", "QiYi / X-Man", "GoCube / Rubik's", "Giiker"].map((b) => (
                    <span className="brand-chip" key={b}>
                      {b}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {!bluetooth.supported && (
              <div className="inline-warn">
                <ShieldCheck size={15} />
                <span>
                  Este navegador no soporta Web Bluetooth. Usa <b>Chrome o Edge</b> (Android o escritorio) y abre la app en <code>localhost</code> o{" "}
                  <code>https://</code>. En iPhone no es posible conectar por Bluetooth.
                </span>
              </div>
            )}

            <div className="conn-actions">
              {bluetooth.status !== "connected" ? (
                <>
                  <button
                    className="btn primary"
                    onClick={() => void bluetooth.connect()}
                    onPointerEnter={() => void preloadSmartCube()}
                    disabled={bluetooth.status === "connecting" || !bluetooth.supported}
                  >
                    {bluetooth.status === "connecting" ? <Loader2 size={16} className="spin" /> : <Bluetooth size={16} />}
                    {bluetooth.status === "connecting" ? "Selecciona tu cubo…" : "Conectar cubo por Bluetooth"}
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => void bluetooth.connect({ acceptAllDevices: true })}
                    onPointerEnter={() => void preloadSmartCube()}
                    disabled={bluetooth.status === "connecting" || !bluetooth.supported}
                    title="Muestra todos los dispositivos Bluetooth cercanos, no solo los cubos conocidos"
                  >
                    Buscar otros dispositivos
                  </button>
                </>
              ) : (
                <button className="btn ghost" onClick={onGoSolve}>
                  <Radio size={15} /> Ir a resolver
                </button>
              )}
              <span className="conn-note">
                Los giros solo se registran mientras el timer está en marcha. Si tu cubo no aparece en la lista, usa «Buscar otros dispositivos»; el navegador
                recuerda el permiso para las próximas conexiones.
              </span>
            </div>
          </div>
        </section>

        {/* ---------------- Room bridge ---------------- */}
        <section className={`card conn-card ${roomOpen ? "is-connected" : ""}`}>
          <header className="conn-head">
            <span className="conn-icon room">
              <MonitorSmartphone size={20} />
            </span>
            <div>
              <h2>Puente ordenador ↔ móvil</h2>
              <p>Comparte el timer y el cubo 3D en tiempo real entre dispositivos con un código de sala.</p>
            </div>
            <span className={`conn-badge ${roomOpen ? "connected" : joined ? "connecting" : ""}`}>
              {roomOpen ? (room.role === "source" ? "Ordenador" : room.role === "camera" ? "Cámara" : "Espectador") : joined ? "Conectando…" : "Inactivo"}
            </span>
          </header>

          <div className="conn-body">
            {!joined ? (
              <>
                <div className="form-row room-row">
                  <label className="field">
                    <span>
                      <KeyRound size={12} /> Código de sala
                    </span>
                    <div className="input-group">
                      <input
                        className="input mono uppercase"
                        value={roomInput}
                        maxLength={12}
                        onChange={(e) => setRoomInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                        placeholder="ABC12"
                      />
                      <button className="icon-btn" title="Copiar código" onClick={copyRoom}>
                        <Copy size={15} />
                      </button>
                      <button className="icon-btn" title="Generar código nuevo" onClick={() => setRoomInput(getRoomCode())}>
                        <RefreshCw size={15} />
                      </button>
                    </div>
                  </label>
                  <label className="field">
                    <span>Tu nombre en la sala</span>
                    <input className="input" value={name} maxLength={30} onChange={(e) => setName(e.target.value)} placeholder="Ej.: PC de casa" />
                  </label>
                </div>
                <div className="role-picker">
                  <button className={`role-option ${role === "source" ? "on" : ""}`} onClick={() => setRole("source")}>
                    <span className="role-icon">
                      <Cpu size={18} />
                    </span>
                    <span>
                      <b>Soy la fuente</b>
                      <small>Este dispositivo resuelve y transmite su timer, su cubo 3D y sus giros.</small>
                    </span>
                  </button>
                  <button className={`role-option ${role === "viewer" ? "on" : ""}`} onClick={() => setRole("viewer")}>
                    <span className="role-icon"><Smartphone size={18} /></span>
                    <span><b>Soy espectador</b><small>Ve el solve de otro dispositivo.</small></span>
                  </button>
                  <button className={`role-option ${role === "camera" ? "on" : ""}`} onClick={() => setRole("camera")}>
                    <span className="role-icon"><Camera size={18} /></span>
                    <span><b>Soy cámara</b><small>Este móvil analiza el cubo y envía los giros al ordenador.</small></span>
                  </button>
                </div>
                <div className="conn-actions">
                  <button className="btn primary" onClick={joinRoom}>
                    <Wifi size={16} /> {role === "source" ? "Conectar ordenador" : role === "camera" ? "Conectar cámara móvil" : "Ver la sala en directo"}
                  </button>
                  <span className="conn-note">
                    La sala usa el WebSocket local si existe o, automáticamente, un relay seguro en la nube: funciona en Vercel y entre redes distintas.
                  </span>
                </div>
              </>
            ) : (
              <div className="device-panel">
                <div className={`device-orb ${roomOpen ? "on" : ""}`}>
                  <span className="orb-ring" />
                  <span className="orb-ring d2" />
                  <span className="orb-core">{roomOpen ? <Wifi size={22} /> : <Loader2 size={22} className="spin" />}</span>
                </div>
                <div className="device-info">
                  <b>
                    Sala <span className="mono">{room.roomCode}</span>
                  </b>
                  <span>
                    {roomOpen
                      ? room.role === "source"
                        ? "Ordenador conectado. Abre Solve y resuelve con normalidad."
                        : room.role === "camera"
                          ? "Cámara conectada. Activa la cámara y espera a iniciar el solve en el ordenador."
                          : "Recibiendo el solve en directo."
                      : "Reintentando conexión con el servidor…"}
                  </span>
                  <div className="device-tags">
                    <span className="tag ok">
                      <Users size={12} /> {room.clients} {room.clients === 1 ? "dispositivo" : "dispositivos"}
                    </span>
                    <span className="tag mono">tú: {name || room.deviceName}</span>
                    {room.transport && (
                      <span className="tag" title={room.transport.detail}>
                        <Globe2 size={12} /> {room.transport.label}
                      </span>
                    )}
                    {roomOpen && room.role === "source" && room.counts.camera > 0 && (
                      <span className="tag ok">
                        <Camera size={12} /> {room.counts.cameraName ? `Cámara: ${room.counts.cameraName}` : "Cámara conectada"}
                      </span>
                    )}
                    {roomOpen && room.role === "viewer" && room.mirror.active && (
                      <span className="tag">
                        <Radio size={12} /> señal recibida
                      </span>
                    )}
                  </div>
                </div>
                <div className="device-actions">
                  {roomOpen && room.role !== "camera" && (
                    <button className="btn ghost" onClick={onGoSolve}>
                      <ArrowRight size={15} /> Ir a Solve
                    </button>
                  )}
                  <button
                    className="btn danger-ghost"
                    onClick={() => {
                      room.leave();
                      toast("info", "Sala abandonada");
                    }}
                  >
                    <WifiOff size={15} /> Salir
                  </button>
                </div>
              </div>
            )}

            {joined && roomOpen && room.role === "source" && (
              <div className="invite-box">
                {qrData && <img src={qrData} alt="Código QR para unir el móvil como cámara" width={132} height={132} />}
                <div className="invite-text">
                  <b>Invitar al móvil</b>
                  <p>
                    Escanea el QR con el móvil o comparte un enlace: se unirá a la sala <span className="mono">{room.roomCode}</span> como cámara (o como espectador) y
                    se conectará solo.
                  </p>
                  <div className="invite-actions">
                    <button className="btn ghost sm" onClick={() => copyInvite("camera")}>
                      <Camera size={14} /> Enlace cámara
                    </button>
                    <button className="btn ghost sm" onClick={() => copyInvite("viewer")}>
                      <Smartphone size={14} /> Enlace espectador
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="steps-inline">
              <div className="step">
                <span>1</span>
                <p>
                  Ordenador: elige <b>Soy la fuente</b>, pulsa <b>Conectar ordenador</b> y abre <b>Solve</b>.
                </p>
              </div>
              <div className="step">
                <span>2</span>
                <p>
                  Móvil: escanea el QR o abre el enlace de cámara (o escribe el código <b className="mono">{roomInput}</b> con rol <b>Cámara</b>) y pulsa{" "}
                  <b>Activar cámara</b>.
                </p>
              </div>
              <div className="step">
                <span>3</span>
                <p>
                  En el ordenador pulsa Start y resuelve: la cámara móvil detectará los giros, aparecerán en directo y el timer se detendrá solo al completar el cubo.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ---------------- Web Serial ---------------- */}
        <section className={`card conn-card ${serialConnected ? "is-connected" : ""}`}>
          <header className="conn-head">
            <span className="conn-icon usb">
              <Usb size={20} />
            </span>
            <div>
              <h2>USB directo · Web Serial</h2>
              <p>Conecta un adaptador o cubo por cable al ordenador y lee sus giros sin instalar nada más.</p>
            </div>
            <span className={`conn-badge ${webSerial.status === "connected" ? "connected" : webSerial.status === "connecting" ? "connecting" : ""}`}>
              {webSerial.status === "connected" ? `Conectado · ${webSerial.baud} baud` : webSerial.status === "connecting" ? "Abriendo…" : "Desconectado"}
            </span>
          </header>
          <div className="conn-body">
            {!webSerial.supported && (
              <div className="inline-warn">
                <ShieldCheck size={15} />
                <span>
                  Web Serial solo está disponible en <b>Chrome o Edge de escritorio</b>. En móvil o Firefox usa el puente serie del servidor.
                </span>
              </div>
            )}
            <div className="form-row">
              <label className="field">
                <span>Velocidad (baudios)</span>
                <select className="input select" value={baud} onChange={(e) => setBaud(Number(e.target.value))} disabled={serialConnected}>
                  {BAUD_RATES.map((b) => (
                    <option key={b} value={b}>
                      {b} baud
                    </option>
                  ))}
                </select>
              </label>
              <div className="field field-grow">
                <span>Estado</span>
                <div className="status-line">
                  <span className={`status-dot ${serialConnected ? "on" : ""}`} />
                  {serialConnected ? `Leyendo movimientos a ${webSerial.baud} baudios` : "Sin puerto seleccionado"}
                  {lastSignal?.source === "USB" && serialConnected && (
                    <span className="tag mono" style={{ marginLeft: 8 }}>
                      último giro: <b>{lastSignal.move}</b>
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="conn-actions">
              {serialConnected ? (
                <button className="btn danger-ghost" onClick={() => webSerial.disconnect()}>
                  <Unplug size={15} /> Cerrar puerto USB
                </button>
              ) : (
                <button className="btn primary" onClick={() => webSerial.connect(baud)} disabled={!webSerial.supported || webSerial.status === "connecting"}>
                  {webSerial.status === "connecting" ? <Loader2 size={16} className="spin" /> : <Plug size={16} />}
                  {webSerial.status === "connecting" ? "Selecciona el puerto…" : "Elegir puerto USB"}
                </button>
              )}
              <span className="conn-note">Se abrirá el diálogo del navegador para escoger el puerto serie.</span>
            </div>
            <SerialProtocol />
          </div>
        </section>

        {/* ---------------- Server serial bridge ---------------- */}
        <section className={`card conn-card ${serverSerial.isOpen ? "is-connected" : ""}`}>
          <header className="conn-head">
            <span className="conn-icon bridge">
              <Router size={20} />
            </span>
            <div>
              <h2>Puente serie del servidor</h2>
              <p>El backend abre el puerto USB y reenvía cada giro a una sala: ideal para que el móvil vea un cubo conectado al PC.</p>
            </div>
            <span className={`conn-badge ${serverSerial.isOpen ? "connected" : ""}`}>{serverSerial.isOpen ? "Puerto abierto" : "Cerrado"}</span>
          </header>
          <div className="conn-body">
            {serverSerial.isOpen ? (
              <div className="device-panel">
                <div className="device-orb on">
                  <span className="orb-ring" />
                  <span className="orb-ring d2" />
                  <span className="orb-core">
                    <Cable size={22} />
                  </span>
                </div>
                <div className="device-info">
                  <b className="mono">{serverSerial.path}</b>
                  <span>
                    {serverSerial.baud} baudios · reenviando a la sala <b className="mono">{serverSerial.room}</b>
                  </span>
                  <div className="device-tags">
                    <span className="tag ok">
                      <Check size={12} /> Puente activo
                    </span>
                    {lastSignal && Date.now() - lastSignal.at < 60000 && (
                      <span className="tag mono">
                        actividad: <b>{lastSignal.move}</b>
                      </span>
                    )}
                  </div>
                </div>
                <button className="btn danger-ghost" onClick={() => serverSerial.close()} disabled={serverSerial.busy}>
                  <Unplug size={15} /> Cerrar puente
                </button>
              </div>
            ) : (
              <>
                <div className="form-row">
                  <label className="field field-grow">
                    <span>Puerto detectado</span>
                    {serverSerial.ports.length > 0 ? (
                      <select className="input select" value={portPath} onChange={(e) => setPortPath(e.target.value)}>
                        {serverSerial.ports.map((p) => (
                          <option key={p.path} value={p.path}>
                            {p.path}
                            {p.manufacturer ? ` · ${p.manufacturer}` : p.friendlyName ? ` · ${p.friendlyName}` : p.vendorId ? ` · ${p.vendorId}:${p.productId}` : ""}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input className="input mono" placeholder="COM3 o /dev/ttyUSB0" value={portPath} onChange={(e) => setPortPath(e.target.value)} />
                    )}
                  </label>
                  <label className="field">
                    <span>Baudios</span>
                    <select className="input select" value={serverBaud} onChange={(e) => setServerBaud(Number(e.target.value))}>
                      {BAUD_RATES.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Sala de destino</span>
                    <input className="input mono uppercase" value={roomInput} maxLength={12} onChange={(e) => setRoomInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} />
                  </label>
                </div>
                {serverSerial.portsError && <div className="inline-warn">{serverSerial.portsError}</div>}
                <div className="conn-actions">
                  <button className="btn ghost" onClick={() => serverSerial.refreshPorts()} disabled={serverSerial.portsLoading}>
                    <RefreshCw size={15} className={serverSerial.portsLoading ? "spin" : ""} /> Buscar puertos
                  </button>
                  <button
                    className="btn primary"
                    onClick={() => {
                      if (!portPath.trim()) {
                        toast("error", "Selecciona un puerto serie");
                        return;
                      }
                      serverSerial.open(portPath.trim(), serverBaud, roomInput || "LOBBY");
                    }}
                    disabled={serverSerial.busy || !portPath.trim()}
                  >
                    {serverSerial.busy ? <Loader2 size={16} className="spin" /> : <PlugZap size={16} />} Abrir puente serie
                  </button>
                  <button
                    className="btn ghost"
                    onClick={() => {
                      if (serverSerial.isOpen) {
                        room.join(roomInput, "viewer", name);
                        toast("info", "Conectado como espectador del puente");
                      } else {
                        room.join(roomInput, "viewer", name);
                        toast("info", `Esperando señal en la sala ${roomInput}…`);
                      }
                    }}
                  >
                    <Globe2 size={15} /> {room.role === "viewer" && room.roomCode === roomInput ? "Ya estás como espectador" : "Ver esta sala como espectador"}
                  </button>
                </div>
                <div className="steps-inline compact">
                  <div className="step">
                    <span>1</span>
                    <p>
                      Conecta el cubo o adaptador USB al ordenador donde corre <code>npm start</code>.
                    </p>
                  </div>
                  <div className="step">
                    <span>2</span>
                    <p>Abre el puente en el puerto correcto; cada línea recibida se publica en la sala.</p>
                  </div>
                  <div className="step">
                    <span>3</span>
                    <p>En el móvil, abre TurnLab, entra como espectador de la misma sala y ve a Solve.</p>
                  </div>
                </div>
              </>
            )}
            <SerialProtocol />
          </div>
        </section>

        {/* ---------------- FAQ ---------------- */}
        <section className="card conn-card faq-card">
          <header className="conn-head">
            <span className="conn-icon faq">
              <CircleHelp size={20} />
            </span>
            <div>
              <h2>Preguntas frecuentes y solución de problemas</h2>
              <p>Todo lo necesario para que el cubo, el USB y el móvil funcionen a la primera.</p>
            </div>
          </header>
          <div className="faq-list">
            <Faq q="El botón de Bluetooth no aparece o falla en el móvil">
              Web Bluetooth exige un contexto seguro. En el ordenador vale <code>http://localhost:5173</code>; desde el móvil en la red local necesitas HTTPS: ejecuta{" "}
              <code>npm run dev:https</code> y acepta el certificado autofirmado en el móvil. Usa Chrome en Android; Safari/iPhone no soporta Web Bluetooth.
            </Faq>
            <Faq q="¿Qué cubos inteligentes son compatibles?">
              Todos los que entiende <code>cubing.js</code>: GAN (Gen 1–4, i Carry, Mini), MoYu AI / Weilong, QiYi / X-Man, GoCube, Rubik's Connected y Giiker. El nombre del
              dispositivo aparece en el selector de Bluetooth.
            </Faq>
            <Faq q="He conectado el cubo, pero los giros no se registran">
              Los giros solo cuentan mientras el timer está en marcha (pulsa Start o Espacio). Así puedes mezclar físicamente sin que la app confunda la mezcla con tu solución.
              Al completar el cubo en eventos NxN el timer se detiene solo.
            </Faq>
            <Faq q="¿Cómo funciona el USB?">
              TurnLab habla un protocolo de texto por línea: un giro por línea, opcionalmente con marca de tiempo (<code>R U' R2</code>, <code>R,1240</code> o{" "}
              <code>1240 R</code>). Las líneas vacías y lo que sigue a <code>#</code> se ignoran. Puedes usar un Arduino, ESP32 o cualquier adaptador serie que traduzca tu cubo o
              pulsador.
            </Faq>
            <Faq q="El puente del servidor no encuentra puertos">
              Solo funciona cuando la app se sirve desde el backend de Node (<code>npm run dev</code> o <code>npm start</code>). Si no aparecen puertos, escribe la ruta a mano
              (<code>COM3</code> en Windows, <code>/dev/ttyUSB0</code> en Linux/macOS) y pulsa «Buscar puertos». En Windows puede que necesites instalar el driver del adaptador.
            </Faq>
            <Faq q="¿Cómo funciona la cámara del móvil como sensor?">
              En el ordenador entra en <b>Conectar</b>, elige <b>Soy la fuente</b> y conecta la sala. Escanea el QR o abre el enlace de cámara en el móvil: se unirá solo
              como <b>Cámara</b>. Pulsa <b>Activar cámara</b> en el móvil y coloca el cubo centrado en el cuadrado de detección con las caras U, F y R visibles. Cuando el ordenador
              pulse Start, el scramble viaja al móvil, este calibra los colores y cada giro detectado aparece en el timer, el cubo 3D, el net 2D y el registro de
              movimientos. El seguimiento visual es experimental (3×3): si se pierde, recoloca el cubo y pulsa «Reiniciar seguimiento».
            </Faq>
            <Faq q="¿Y si el ordenador y el móvil están en redes distintas?">
              La sala funciona sin configuración: si TurnLab no detecta su backend Node, usa automáticamente un relay seguro en la nube (MQTT sobre WSS con dos
              servidores públicos de reserva). Por eso funciona en Vercel aunque el ordenador y el móvil estén en redes distintas o con datos móviles. Solo necesitas
              abrir la misma web en ambos dispositivos y compartir el código o el enlace de la sala. La cámara del móvil requiere HTTPS (Vercel ya lo ofrece).
            </Faq>
          </div>
        </section>
      </div>
    </div>
  );
}

function SerialProtocol() {
  return (
    <details className="protocol">
      <summary>Protocolo de texto por serie</summary>
      <pre>{`# un giro por línea; marcas de tiempo opcionales (ms)
R
U'
R2,1240
1250 F
Rw2          # giros anchos para 4x4+
x            # rotaciones (no afectan al estado)`}</pre>
      <p>
        El puente del servidor asigna saltos de tiempo reales si no envías marcas: usa el instante de llegada desde que se abrió el puerto. También puedes enviar{" "}
        <code>MOVE,ms</code> para reconstruir solves grabados.
      </p>
    </details>
  );
}

function Faq({ q, children }: { q: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`faq-item ${open ? "open" : ""}`}>
      <button className="faq-q" onClick={() => setOpen((v) => !v)}>
        <span>{q}</span>
        <span className="faq-toggle">{open ? "−" : "+"}</span>
      </button>
      {open && <div className="faq-a">{children}</div>}
    </div>
  );
}
