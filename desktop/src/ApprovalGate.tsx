import React, {createContext, useContext} from "react";
const Ready = createContext(false);
export const approvalWait = "실시간 연결과 최신 계좌 상태를 확인한 뒤 다시 시도하세요.";
export function ApprovalGate({ready, children}: React.PropsWithChildren<{ready:boolean}>) {
  return <Ready.Provider value={ready}>{children}</Ready.Provider>;
}
export function useApprovalReady() { return useContext(Ready); }
