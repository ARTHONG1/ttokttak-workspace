export interface Options {
  style: number
  mono: boolean
  title: string
  subject: string
  grade: string
  showName: boolean
  large: boolean
  roomy: boolean
  mode: 'student' | 'teacher' | 'quick'
  convertInitials: boolean
}
export interface Page {
  svg: string
  ids: string[]
  copies: number
}
export const defaults: Options = {
  style: 0,
  mono: false,
  title: '학습지',
  subject: '',
  grade: '',
  showName: true,
  large: false,
  roomy: false,
  mode: 'student',
  convertInitials: false,
}
export const themes: readonly { id: string; name: string; accent: string; description: string }[] =
  [
    { id: 'classic', name: '클래스 베이직', accent: '#12645e', description: '한눈에 읽는 수업용' },
    { id: 'soft', name: '말랑 교실', accent: '#614180', description: '큰 글씨와 둥근 답칸' },
    { id: 'notes', name: '오늘의 노트', accent: '#234f82', description: '줄 노트와 복습 여백' },
    { id: 'exam', name: '단원평가', accent: '#24374f', description: '두 단으로 보는 시험지' },
    { id: 'mission', name: '미션 탐험대', accent: '#185876', description: '문제마다 체크 깃발' },
    { id: 'eco', name: '잉크 절약', accent: '#202020', description: '짧은 퀴즈는 한 장에 두 부' },
  ]
