import {createContext, useContext, useEffect, useState} from "react";
import {DeviceEventEmitter, TurboModuleRegistry, useWindowDimensions, type TurboModule} from "react-native";

interface DeskWindow extends TurboModule {
  dpi():number;
}
const windowMetrics=TurboModuleRegistry.get<DeskWindow>("TradingDeskWindow");

export function useWindowDpi() {
  const [dpi,setDpi]=useState(()=>windowMetrics?.dpi());
  useEffect(()=>{
    if (!windowMetrics) return;
    const sub=DeviceEventEmitter.addListener("TradingDeskDpiChanged",setDpi);
    setDpi(windowMetrics.dpi());
    return ()=>sub.remove();
  },[]);
  return dpi;
}

export const DeskViewport = createContext<{width:number; height:number; scale:number} | null>(null);

export function useDeskViewport() {
  const initial = useWindowDimensions();
  return useContext(DeskViewport) ?? initial;
}
