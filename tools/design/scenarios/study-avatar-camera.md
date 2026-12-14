# AvatarCamera — מצלמת אווטאר

The [scenario](study-avatar-camera.json) uses the app’s Study page and its existing chat page panel. Each frame has a Hebrew RTL and English LTR version at 390 px and 1280 px.

## Copy before and after `47486f6`

| Frame | Previous copy | Updated copy |
| --- | --- | --- |
| Preparation · עברית | פתחי מצלמה וממשיכים | פתחי מצלמה כדי להמשיך |
| Preparation · English | Open the camera and continue | Open the camera to continue |
| Recording · עברית | התחילי הקלטה (ספירה לאחור 3 שניות) | התחלת הקלטה (3 שנ') |
| Recording · English | Start recording (3-second countdown) | Start recording (3s) |
| Lip sync installation · עברית | (כ-7GB, כמה דקות) | (כ-7 GB, כמה דקות) |
| Lip sync installation · English | (about 7 GB, a few minutes) | (about 7 GB, a few minutes) |

The commit changes copy only. The comparison tracks the affected controls, including the shorter recording button at phone width. The live captures use the copy from the app build being rendered.

## Frames

- **Before use** shows the existing warning and its two choices.
- **Preparation** shows the setup steps, checklist and primary button.
- **Recording** shows the recording controls before camera permission. The capture never opens a camera.
- **Installation** shows the lip sync card during the PyTorch step on a supported computer with a saved clip. The progress is a mocked status, with no download or installation.
- **In chat** opens the Study card into the existing page panel and shows the preparation step with the same primary button.
