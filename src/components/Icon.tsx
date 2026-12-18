import type { SVGProps } from "react";

const paths: Record<string, string> = {
  home: "m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  users: "M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m6-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm7-3a4 4 0 0 1 0 8m5 5v-2a4 4 0 0 0-3-3.87",
  calendar: "M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2z",
  settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0-6v3m0 14v3m10-10h-3M5 12H2m17.07-7.07-2.12 2.12M7.05 16.95l-2.12 2.12m14.14 0-2.12-2.12M7.05 7.05 4.93 4.93",
  plus: "M12 5v14m-7-7h14",
  arrow: "M5 12h14m-7-7 7 7-7 7",
  chevron: "m9 18 6-6-6-6",
  back: "m15 18-6-6 6-6M9 12h11",
  check: "m5 12 4 4L19 6",
  close: "m18 6-12 12M6 6l12 12",
  download: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4m4-5 5 5 5-5m-5 5V3",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6M8 13h8m-8 4h8",
  suitcase: "M10 6V4a2 2 0 0 1 2-2h0a2 2 0 0 1 2 2v2m-11 0h14a2 2 0 0 1 2 2v11H3V8a2 2 0 0 1 2-2zm-2 5h18m-13-3v2m8-2v2",
  wallet: "M3 6V5a2 2 0 0 1 2-2h14v4M3 6h16a2 2 0 0 1 2 2v11H5a2 2 0 0 1-2-2zm18 5h-5a2 2 0 0 0 0 4h5m-4-2h.01",
  document: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6M8 13h8m-8 4h8",
  logout: "M10 17l5-5-5-5m5 5H3m9-9h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7",
  globe: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm-10-10h20M12 2a15 15 0 0 1 0 20m0-20a15 15 0 0 0 0 20",
};

interface IconProps extends SVGProps<SVGSVGElement> {
  name: keyof typeof paths;
  size?: number;
}

export function Icon({ name, size = 20, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height={size}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.7"
      viewBox="0 0 24 24"
      width={size}
      {...props}
    >
      <path d={paths[name]} />
    </svg>
  );
}
