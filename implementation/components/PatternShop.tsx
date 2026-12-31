"use client";

// Start page: a header section plus every pattern as a "product" card. With a
// design picture the card is a two-picture carousel (design, then the pattern
// thumbnail); without one it shows only the thumbnail. Clicking a card opens
// the pattern on the canvas page.

import { useState } from "react";

interface Props {
  patterns: string[];
  /** Display titles (the `name` field of the pattern files), by file name. */
  titles?: Record<string, string>;
  /** The pattern currently open in the editor (marked on its card). */
  currentPattern: string;
  /** True if the current pattern has unsaved changes. */
  currentDirty: boolean;
  onOpen: (name: string) => void;
  /** Error from loading a pattern, if any. */
  status?: string | null;
  /** The tailor-mode switch, shown top right. */
  tailorSwitch?: React.ReactNode;
  /** Which pictures exist per pattern (kind → version for cache busting);
   *  undefined while not loaded yet. */
  images?: Record<string, PatternImageInfo>;
  /** When set (tailor mode), a "+ New pattern" card calls it. */
  onNewPattern?: () => void;
}

export type PatternImageInfo = { design?: number; thumbnail?: number };

const SLIDES = [
  { kind: "design", label: "Design" },
  { kind: "thumbnail", label: "Pattern" },
] as const;

function ProductCard({
  name,
  title,
  current,
  dirty,
  onOpen,
  images,
}: {
  name: string;
  /** Shown title (the pattern's `name` field, else the file name). */
  title: string;
  current: boolean;
  dirty: boolean;
  onOpen: () => void;
  images?: PatternImageInfo;
}) {
  const [slide, setSlide] = useState(0);
  const [missing, setMissing] = useState<Record<string, boolean>>({});
  // The carousel only when there is a design picture; else just the thumbnail.
  const slides = images?.design && !missing.design ? SLIDES : SLIDES.filter((x) => x.kind === "thumbnail");
  const carousel = slides.length > 1;
  const go = (e: React.MouseEvent, i: number) => {
    e.stopPropagation(); // carousel controls must not open the pattern
    setSlide((i + slides.length) % slides.length);
  };
  const s = slides[Math.min(slide, slides.length - 1)];
  const version = images?.[s.kind];

  return (
    <article
      className={`product-card${current ? " current" : ""}`}
      onClick={onOpen}
      role="link"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
      }}
      title={`Open ${title}`}
    >
      <div className="product-carousel">
        {missing[s.kind] || (images && !version) ? (
          <div className="product-placeholder">
            {s.kind === "design" ? "No design picture yet" : "No pattern preview yet"}
            {s.kind === "thumbnail" && <span>It is created on “Save & done” in edit mode.</span>}
          </div>
        ) : (
          <img
            key={`${s.kind}-${version ?? ""}`}
            src={`/api/pattern-images/${s.kind}/${encodeURIComponent(name)}${version ? `?v=${version}` : ""}`}
            alt={`${title} — ${s.label}`}
            onError={() => setMissing((m) => ({ ...m, [s.kind]: true }))}
          />
        )}
        {carousel && (
          <>
            <span className="product-slide-label">{s.label}</span>
            <button className="carousel-btn prev" onClick={(e) => go(e, slide - 1)} aria-label="Previous picture">
              ‹
            </button>
            <button className="carousel-btn next" onClick={(e) => go(e, slide + 1)} aria-label="Next picture">
              ›
            </button>
            <div className="carousel-dots">
              {slides.map((d, i) => (
                <button
                  key={d.kind}
                  className={`carousel-dot${i === slide ? " active" : ""}`}
                  onClick={(e) => go(e, i)}
                  aria-label={`Show ${d.label} picture`}
                />
              ))}
            </div>
          </>
        )}
      </div>
      <div className="product-info">
        <h3>{title}</h3>
      </div>
    </article>
  );
}

function NewPatternCard({ onClick }: { onClick: () => void }) {
  return (
    <button className="product-card new-pattern-card" onClick={onClick} title="Create a new pattern">
      <span className="new-pattern-plus" aria-hidden>+</span>
      <span>New pattern</span>
    </button>
  );
}

export function PatternShop({
  patterns,
  titles = {},
  currentPattern,
  currentDirty,
  onOpen,
  status,
  tailorSwitch,
  images,
  onNewPattern,
}: Props) {
  return (
    <div className="shop">
      <header className="shop-hero">
        {tailorSwitch && <div className="shop-topbar">{tailorSwitch}</div>}
        <img width="15%" src="/imgs/logo.svg" alt="Logo"></img>
        <h1>delisi</h1>
        <p className="subtitle">patterns made to measure</p>
      </header>
      <section className="shop-grid-wrap">
        <p className="instructions">select a pattern → select your (saved) measurements → print  😎</p>
        {status && <p className="reload-err">{status}</p>}
        {patterns.length === 0 && !onNewPattern ? (
          <p className="subtitle">No patterns found in patterndefinitions/.</p>
        ) : (
          <div className="shop-grid">
            {onNewPattern && <NewPatternCard onClick={onNewPattern} />}
            {patterns.map((name) => (
              <ProductCard
                // Remount when a picture changes (resets the "missing" flags).
                key={`${name}:${images?.[name]?.design ?? ""}:${images?.[name]?.thumbnail ?? ""}`}
                name={name}
                title={titles[name] || name}
                current={name === currentPattern}
                dirty={name === currentPattern && currentDirty}
                onOpen={() => onOpen(name)}
                images={images ? images[name] ?? {} : undefined}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
