import { ImageResponse } from "next/og";

export const runtime = "edge";

export const size = {
  width: 32,
  height: 32,
};
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          fontSize: 19,
          background: "linear-gradient(135deg, #0071E3, #2997FF)",
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "white",
          fontWeight: 700,
          borderRadius: "8px",
          fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif",
        }}
      >
        V
      </div>
    ),
    {
      ...size,
    }
  );
}
