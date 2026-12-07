# Vendored libraries

- `lightweight-charts.js`: TradingView Lightweight Charts™ v5.3.0 standalone production build (`dist/lightweight-charts.standalone.production.js` from the npm package `lightweight-charts@5.3.0`). Licensed under Apache License 2.0; see `LIGHTWEIGHT-CHARTS-LICENSE.txt`.

  Attribution notice: TradingView Lightweight Charts™ Copyright (c) 2026 TradingView, Inc. https://www.tradingview.com/

  The chart pages show this notice with a link to https://www.tradingview.com/ under each price chart (web/market.js, desktop chart frame), as the licence's NOTICE requires. The built-in logo is turned off because it injects a `<style>` element that the app's CSP (`style-src 'self'`) blocks.

To update: `npm pack lightweight-charts@<version>`, copy `package/dist/lightweight-charts.standalone.production.js` here and update the version above.
