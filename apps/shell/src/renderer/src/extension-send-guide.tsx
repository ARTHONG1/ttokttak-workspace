import type { ReactElement } from 'react'
import { FeatureVideoButton, RECORD_VIDEO } from './sign/sign-video'

/**
 * The web edition's how-to under [나이스로 보내기] and [K-에듀파인으로 보내기]: the work goes
 * through the 똑딱작업실 Chrome extension, so the teacher needs the extension and a 업무포털
 * sign-in in the same Chrome. The 교육청 choice and the sign-in screen come up on the way to
 * the 업무포털 after the extension's send button, so the steps say what will appear.
 */
export function ExtensionSendGuide({ target }: { target: 'neis' | 'edufine' }): ReactElement {
  const place = target === 'neis' ? '나이스' : 'K-에듀파인'
  const sendButton = target === 'neis' ? '[나이스로 보내기]' : 'K-에듀파인 품의서 옆 [보내기]'
  const lastStep =
    target === 'neis'
      ? '나이스 입력 화면까지 이동해 글을 채워요. 내용을 확인한 뒤 [저장]은 직접 눌러 주세요.'
      : 'K-에듀파인 품의등록 화면에서 예산 줄과 물품·용역 구분을 고르면 품의를 채워요. 확인한 뒤 저장·결재는 직접 해 주세요.'
  return (
    <div className="sf-ext-guide" data-testid={'ext-guide-' + target}>
      <p className="sf-ext-guide-alert">
        꼭 <b>크롬</b>에서 <b>{place}(업무포털)에 로그인한 상태</b>로 확장 프로그램을 써야 오류 없이
        들어가요.
      </p>
      <ol className="sf-ext-guide-steps">
        <li>
          <b>확장 프로그램 설치</b>: 처음 한 번만{' '}
          <a href="/edufine/extension.zip" download data-testid="ext-guide-download">
            확장 프로그램 다운로드
          </a>
          로 받아 크롬에 설치해요. 설치 방법은{' '}
          <a
            href={'https://www.youtube.com/watch?v=' + RECORD_VIDEO.youtubeId}
            target="_blank"
            rel="noreferrer"
            data-testid="ext-guide-install-video"
          >
            사용법 동영상
          </a>
          에 있어요. 영상을 보며 따라 설치해 주세요.
          <span className="sf-ext-guide-install-alert" data-testid="ext-guide-install-alert">
            설치할 때 꼭 지켜 주세요. ① 크롬 주소창에 <b>chrome://extensions</b>를 열고 오른쪽 위{' '}
            <b>개발자 모드</b>를 켜요. ② 받은 <b>ZIP 파일은 압축을 풀지 말고 그대로</b> 그 화면에
            끌어다 놓아요.
          </span>
        </li>
        <li>
          <b>보내기</b>: 크롬 오른쪽 위의 똑딱작업실 확장 아이콘을 누르고 {sendButton}를 눌러요.
        </li>
        <li>
          <b>교육청 고르기</b>: 업무포털로 이동하는 중에 교육청을 묻는 화면이 나오면 우리 교육청을
          골라요. 처음 한 번만 물어요.
        </li>
        <li>
          <b>로그인</b>: 업무포털 로그인 화면이 나오면 로그인해요. 로그인 정보는 어느 서버에도
          저장되지 않아요. 원하면 확장 프로그램 설정에서 이 PC의 크롬에만 PIN으로 잠가 둘 수 있어요.
        </li>
        <li>
          <b>자동 입력</b>: {lastStep}
        </li>
      </ol>
      <div className="sf-ext-guide-video">
        <span>처음이시면 사용법 영상을 먼저 보시면 쉬워요.</span>
        <FeatureVideoButton video={RECORD_VIDEO} variant="page" label="사용법 동영상" />
      </div>
    </div>
  )
}
