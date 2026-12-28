import {createContext, useContext} from "react";
import {useWindowDimensions} from "react-native";

export const DeskViewport = createContext<{width:number; height:number; scale:number} | null>(null);

export function useDeskViewport() {
  const initial = useWindowDimensions();
  return useContext(DeskViewport) ?? initial;
}
