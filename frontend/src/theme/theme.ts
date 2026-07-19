import { createTheme } from "@mantine/core";
import { brand, inkScale } from "./tokens";

export const theme = createTheme({
  colors: { ink: inkScale },
  primaryColor: "ink",
  primaryShade: { light: 9, dark: 0 },
  defaultRadius: 0,
  fontFamily: brand.fontSans,
  fontFamilyMonospace: brand.fontMono,
  headings: { fontFamily: brand.fontSans },
  spacing: brand.space,
  components: {
    Paper: { defaultProps: { radius: 0 } },
    Button: { defaultProps: { radius: 0 } },
    Card: { defaultProps: { radius: 0 } },
    Modal: { defaultProps: { radius: 0 } },
    Input: { defaultProps: { radius: 0 } },
  },
});
