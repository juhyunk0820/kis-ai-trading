// 앱 데이터 이해 계층(src/semantic): 개체 목록, ref, 합성 조회, 결과 정리, 플레이북.
// 화면(API), 앱 안 AI(AX 총괄·보고서), 외부 AI(MCP)가 모두 이 한 곳을 쓴다. 가져오기만 해도 도구와 결과 정리가 등록된다.
import './tools.ts';
import './shape.ts';
export { entities, entity, catalogText } from './entities.ts';
export { parseRef, formatRef, ref, refKinds } from './refs.ts';
export { entityGet, orderLineage, symbol360, strategy360, decisionReplay, schemaDescribe, SemanticError } from './views.ts';
export { playbooks, playbook, playbookPrompt, serverInstructions } from './playbooks.ts';
