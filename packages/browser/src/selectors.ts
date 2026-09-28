export const selectors = {
  composer: '[data-testid="tweetTextarea_0"]',
  postButton: '[data-testid="tweetButtonInline"], [data-testid="tweetButton"]',
  fileInput: 'input[type="file"][data-testid="fileInput"], input[type="file"]',
  replyButton: '[data-testid="reply"]',
  loginMarker: 'input[autocomplete="username"], a[href="/login"]',
  loggedInMarker: '[data-testid="SideNav_AccountSwitcher_Button"], a[data-testid="AppTabBar_Home_Link"]',
  mediaError: '[data-testid="toast"] [role="alert"], [role="alert"]'
} as const;
