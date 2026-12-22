import { Check } from "lucide-react";
import type { EventId } from "../../shared/types";
import { EVENT_GROUPS, getEvent } from "../lib/events";
import { Modal } from "./Modal";

interface EventPickerProps {
  open: boolean;
  onClose: () => void;
  value: EventId;
  onSelect: (event: EventId) => void;
}

export function EventPicker({ open, onClose, value, onSelect }: EventPickerProps) {
  const current = getEvent(value);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Elige tu evento WCA"
      subtitle="Los 17 eventos oficiales: scrambles, timer, historial y análisis disponibles en todos."
      size="xl"
    >
      <div className="event-picker">
        {EVENT_GROUPS.map((group) => (
          <div key={group.label} className="event-group">
            <div className="event-group-label">{group.label}</div>
            <div className="event-grid">
              {group.events.map((ev) => {
                const active = ev.id === value;
                return (
                  <button
                    key={ev.id}
                    className={`event-option ${active ? "active" : ""}`}
                    style={{ "--ev-accent": ev.accent } as React.CSSProperties}
                    onClick={() => {
                      onSelect(ev.id);
                      onClose();
                    }}
                  >
                    <span className="event-option-badge">{ev.short}</span>
                    <span className="event-option-body">
                      <span className="event-option-name">{ev.name}</span>
                      <span className="event-option-desc">{ev.phase !== "none" ? ev.phaseLabel : ev.scrambleHint}</span>
                    </span>
                    {active && (
                      <span className="event-option-check">
                        <Check size={14} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="event-picker-foot">
        <span className="event-dot" style={{ background: current.accent }} />
        <span>
          <b>{current.name}</b> — {current.description}
        </span>
      </div>
    </Modal>
  );
}
