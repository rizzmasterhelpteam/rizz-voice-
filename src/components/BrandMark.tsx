import React from 'react';

interface BrandMarkProps {
  size?: 'sm' | 'md' | 'lg';
  label?: string;
}

export const BrandMark: React.FC<BrandMarkProps> = ({ size = 'md', label = 'Rizz Voice' }) => {
  const iconSize = size === 'sm' ? 'w-6 h-5' : size === 'lg' ? 'w-8 h-7' : 'w-7 h-6';
  const textSize = size === 'sm' ? 'text-lg' : size === 'lg' ? 'text-2xl' : 'text-xl';

  return (
    <span className="inline-flex items-center gap-2 select-none whitespace-nowrap shrink-0">
      <svg
        viewBox="0 0 36 28"
        fill="none"
        className={`${iconSize} shrink-0`}
        aria-hidden="true"
      >
        <path
          d="M4 23L2.5 8.5L11.5 14.5L18 4.5L24.5 14.5L33.5 8.5L32 23H4Z"
          stroke="#E53935"
          strokeWidth="3.2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
      <span className={`${textSize} font-bold italic tracking-tight text-[#F5F5F5]`}>
        {label}
      </span>
    </span>
  );
};

interface WaveformBackdropProps {
  bars?: number[];
  active?: boolean;
  subtle?: boolean;
}

const DEFAULT_BARS = [
  0.14, 0.22, 0.36, 0.52, 0.78, 0.62, 0.94, 0.68, 0.85, 0.48, 0.32, 0.2, 0.14,
  0.24, 0.42, 0.66, 0.9, 0.72, 0.56, 0.34, 0.2,
];

export const WaveformBars: React.FC<WaveformBackdropProps> = ({
  bars,
  active = false,
  subtle = false,
}) => {
  const values = bars && bars.length > 0 ? bars : DEFAULT_BARS;
  return (
    <div
      className="flex items-center justify-center gap-[5px] h-14 w-full max-w-[300px] mx-auto"
      aria-hidden="true"
    >
      {values.map((val, idx) => {
        const clamped = Math.max(0.14, Math.min(1, val));
        return (
          <span
            key={idx}
            className="w-[3.5px] rounded-full transition-transform duration-75"
            style={{
              height: `${Math.round(clamped * 52)}px`,
              backgroundColor: active ? '#E53935' : subtle ? 'rgba(229,57,53,0.45)' : 'rgba(229,57,53,0.72)',
              opacity: active ? 0.95 : 0.65,
            }}
          />
        );
      })}
    </div>
  );
};
