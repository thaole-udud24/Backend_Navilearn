// Master reset-and-seed script: wipes all learning data (subjects/knowledge, lessons, question
// bank, flashcards, plan-templates, planning goals/plans, mastery, wrong items, notifications,
// student-subject links, admin assets, student documents) and rebuilds exactly 5 full subjects
// plus a full set of test accounts covering every account/goal/plan/session/notification status.
// Does NOT delete User documents — existing accounts are upserted/updated in place instead, so
// nobody's login is destroyed by a re-run.
// Usage: node scripts/seed-master.js
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { connectDB, disconnectDB } = require('../src/config/db');
const User = require('../src/modules/account/account.auth.model');
const Concept = require('../src/modules/knowledge/knowledge.model');
const LessonItem = require('../src/modules/lesson/lesson.model');
const QuestionItem = require('../src/modules/question-bank/question-bank.model');
const { FlashcardDeckItem, FlashcardItem } = require('../src/modules/flashcard/flashcard.model');
const CardState = require('../src/modules/flashcard/card-state.model');
const PlanTemplateItem = require('../src/modules/plan-template/plan-template.model');
const PlanningGoal = require('../src/modules/planning/planning.goal.model');
const PlanningItem = require('../src/modules/planning/planning.model');
const MasteryItem = require('../src/modules/mastery/mastery.model');
const WrongItem = require('../src/modules/wrong-item/wrong-item.model');
const NotificationItem = require('../src/modules/notification/notification.model');
const StudentSubjectItem = require('../src/modules/student-subject/student-subject.model');
const AssetItem = require('../src/modules/asset/asset.model');
const StudentDocumentItem = require('../src/modules/student-document/student-document.model');
const AssessmentConfigItem = require('../src/modules/assessment-config/assessment-config.model');
const AssessmentItem = require('../src/modules/assessment/assessment.model');
const { ROLES } = require('../src/shared/roles');

const SEED_PASSWORD = process.env.SEED_PASSWORD || 'Test@123456';

function dayShift(days, hour = 19) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
}

const TEST_FILES_DIR = path.resolve(__dirname, '../../test/test-files');
const MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain',
};
function mimeFor(filename) {
  return MIME_BY_EXT[path.extname(filename).toLowerCase()] || 'application/octet-stream';
}
// Copies a real fixture file (from test/test-files) into the upload dir under a unique name, so the
// document preview feature (which extracts real text from the file on disk) has genuine content to
// show instead of a fake stub.
function copyTestFile(subdir, srcName, destName) {
  const dir = path.join(process.cwd(), 'uploads', subdir);
  fs.mkdirSync(dir, { recursive: true });
  const destPath = path.join(dir, destName);
  fs.copyFileSync(path.join(TEST_FILES_DIR, srcName), destPath);
  return fs.statSync(destPath).size;
}

// ---------------------------------------------------------------------------------------------
// 1. Account roster — full set of states requested: locked, active/no-mastery, full-mastery,
//    today's session, overdue session, completed goal, expired/archived goal.
// ---------------------------------------------------------------------------------------------
const ACCOUNTS = [
  { email: 'admin@navilearn.local', fullName: 'Admin NaviLearn', role: ROLES.ADMIN },
  { email: 'student@navilearn.local', fullName: 'Học sinh Test', role: ROLES.STUDENT },
  { email: 'sv.b@navilearn.local', fullName: 'Sinh viên B', role: ROLES.STUDENT },
  { email: 'sv.c@navilearn.local', fullName: 'Sinh viên C', role: ROLES.STUDENT },
  {
    email: 'sv.locked@navilearn.local',
    fullName: 'Sinh viên bị khóa',
    role: ROLES.STUDENT,
    isActive: false,
    lockReason: 'Vi phạm quy định sử dụng (seed demo)',
    lockedAt: dayShift(-5),
  },
  { email: 'sv.d@navilearn.local', fullName: 'Sinh viên D (buổi học hôm nay)', role: ROLES.STUDENT },
  { email: 'sv.e@navilearn.local', fullName: 'Sinh viên E (bị trễ lịch)', role: ROLES.STUDENT },
  { email: 'sv.f@navilearn.local', fullName: 'Sinh viên F (đã hoàn thành mục tiêu)', role: ROLES.STUDENT },
  { email: 'sv.g@navilearn.local', fullName: 'Sinh viên G (mục tiêu hết hạn)', role: ROLES.STUDENT },
];

// ---------------------------------------------------------------------------------------------
// 2. Subject content — 5 subjects x 3 chapters x 2 concepts, each concept with a lesson,
//    2 questions and 3 flashcards.
// ---------------------------------------------------------------------------------------------
const SUBJECTS = [
  {
    name: 'Triết học Mác – Lênin',
    chapters: [
      {
        name: 'Triết học và vấn đề cơ bản của triết học',
        concepts: [
          {
            name: 'Đối tượng và chức năng của triết học',
            lesson:
              'Triết học là hệ thống tri thức lý luận chung nhất của con người về thế giới và vị trí con người trong thế giới đó. Triết học Mác - Lênin có hai chức năng cơ bản: chức năng thế giới quan (cung cấp quan niệm chung nhất về thế giới) và chức năng phương pháp luận (cung cấp nguyên tắc xuất phát để chỉ đạo hoạt động nhận thức và thực tiễn).',
            questions: [
              {
                text: 'Triết học Mác - Lênin có mấy chức năng cơ bản?',
                options: ['1', '2', '3', '4'],
                correct: 1,
                explanation: 'Hai chức năng cơ bản: thế giới quan và phương pháp luận.',
              },
              {
                text: 'Đối tượng nghiên cứu của triết học là gì?',
                options: [
                  'Chỉ các hiện tượng tự nhiên',
                  'Những quy luật chung nhất của tự nhiên, xã hội và tư duy',
                  'Chỉ các quy luật kinh tế',
                  'Chỉ đời sống tinh thần cá nhân',
                ],
                correct: 1,
                explanation: 'Triết học nghiên cứu quy luật chung nhất của tự nhiên, xã hội và tư duy.',
              },
            ],
            cards: [
              { front: 'Triết học là gì?', back: 'Hệ thống tri thức lý luận chung nhất về thế giới và vị trí con người trong thế giới đó.' },
              { front: 'Chức năng thế giới quan của triết học là gì?', back: 'Cung cấp quan niệm chung nhất về thế giới.' },
              { front: 'Chức năng phương pháp luận của triết học là gì?', back: 'Cung cấp nguyên tắc xuất phát chỉ đạo nhận thức và thực tiễn.' },
            ],
          },
          {
            name: 'Vấn đề cơ bản của triết học',
            lesson:
              'Vấn đề cơ bản của triết học có hai mặt. Mặt thứ nhất (bản thể luận) trả lời: giữa vật chất và ý thức, cái nào có trước, cái nào quyết định cái nào. Mặt thứ hai (nhận thức luận) trả lời: con người có khả năng nhận thức được thế giới hay không. Dựa vào cách giải quyết mặt thứ nhất, triết học chia thành chủ nghĩa duy vật và chủ nghĩa duy tâm.',
            questions: [
              {
                text: 'Mặt thứ nhất của vấn đề cơ bản triết học hỏi điều gì?',
                options: [
                  'Con người có nhận thức được thế giới không',
                  'Giữa vật chất và ý thức, cái nào có trước, quyết định cái nào',
                  'Xã hội phát triển theo quy luật nào',
                  'Đạo đức có nguồn gốc từ đâu',
                ],
                correct: 1,
                explanation: 'Mặt thứ nhất là vấn đề bản thể luận: vật chất hay ý thức có trước, quyết định cái nào.',
              },
              {
                text: 'Khả tri luận là quan điểm cho rằng?',
                options: [
                  'Con người không thể nhận thức được thế giới',
                  'Chỉ có thể nhận thức được hiện tượng, không nhận thức được bản chất',
                  'Con người có khả năng nhận thức được thế giới',
                  'Nhận thức chỉ là ảo tưởng chủ quan',
                ],
                correct: 2,
                explanation: 'Khả tri luận khẳng định con người có khả năng nhận thức được thế giới.',
              },
            ],
            cards: [
              { front: 'Vấn đề cơ bản của triết học có mấy mặt?', back: '2 mặt: bản thể luận và nhận thức luận.' },
              { front: 'Mặt thứ hai vấn đề cơ bản triết học hỏi gì?', back: 'Con người có khả năng nhận thức được thế giới hay không.' },
              { front: 'Căn cứ giải quyết mặt thứ nhất, triết học chia thành gì?', back: 'Chủ nghĩa duy vật và chủ nghĩa duy tâm.' },
            ],
          },
        ],
      },
      {
        name: 'Phép biện chứng duy vật',
        concepts: [
          {
            name: 'Hai nguyên lý cơ bản',
            lesson:
              'Phép biện chứng duy vật có hai nguyên lý cơ bản: nguyên lý về mối liên hệ phổ biến (mọi sự vật, hiện tượng đều liên hệ, ràng buộc, tác động qua lại lẫn nhau) và nguyên lý về sự phát triển (sự vật vận động theo khuynh hướng đi lên, từ thấp đến cao, từ đơn giản đến phức tạp).',
            questions: [
              {
                text: 'Nguyên lý về mối liên hệ phổ biến khẳng định điều gì?',
                options: [
                  'Mọi sự vật tồn tại độc lập, tách rời nhau',
                  'Mọi sự vật, hiện tượng liên hệ, tác động qua lại lẫn nhau',
                  'Chỉ có sự vật vật chất mới có liên hệ',
                  'Liên hệ chỉ tồn tại trong tự nhiên',
                ],
                correct: 1,
                explanation: 'Mối liên hệ phổ biến: mọi sự vật, hiện tượng đều liên hệ, tác động qua lại.',
              },
              {
                text: 'Nguyên lý về sự phát triển mô tả khuynh hướng vận động nào?',
                options: ['Đi xuống, thoái hóa', 'Đi lên, từ thấp đến cao', 'Đứng yên, bất biến', 'Tuần hoàn khép kín'],
                correct: 1,
                explanation: 'Phát triển là khuynh hướng vận động đi lên, từ thấp đến cao, từ đơn giản đến phức tạp.',
              },
            ],
            cards: [
              { front: 'Phép biện chứng duy vật có mấy nguyên lý cơ bản?', back: '2 nguyên lý: mối liên hệ phổ biến và sự phát triển.' },
              { front: 'Nguyên lý mối liên hệ phổ biến là gì?', back: 'Mọi sự vật, hiện tượng liên hệ, tác động qua lại lẫn nhau.' },
              { front: 'Nguyên lý về sự phát triển là gì?', back: 'Sự vật vận động theo khuynh hướng đi lên, từ thấp đến cao.' },
            ],
          },
          {
            name: 'Ba quy luật cơ bản',
            lesson:
              'Ba quy luật cơ bản của phép biện chứng duy vật: (1) Quy luật chuyển hóa từ những thay đổi về lượng dẫn đến thay đổi về chất và ngược lại (cách thức của sự phát triển); (2) Quy luật thống nhất và đấu tranh giữa các mặt đối lập (nguồn gốc, động lực của sự phát triển); (3) Quy luật phủ định của phủ định (khuynh hướng của sự phát triển, theo hình xoáy ốc).',
            questions: [
              {
                text: 'Quy luật nào chỉ ra nguồn gốc, động lực của sự phát triển?',
                options: [
                  'Quy luật lượng - chất',
                  'Quy luật thống nhất và đấu tranh giữa các mặt đối lập',
                  'Quy luật phủ định của phủ định',
                  'Quy luật nhân quả',
                ],
                correct: 1,
                explanation: 'Quy luật mâu thuẫn (thống nhất và đấu tranh giữa các mặt đối lập) chỉ ra nguồn gốc, động lực phát triển.',
              },
              {
                text: 'Quy luật phủ định của phủ định mô tả khuynh hướng phát triển theo hình gì?',
                options: ['Đường thẳng', 'Vòng tròn khép kín', 'Đường xoáy ốc đi lên', 'Đường gấp khúc ngẫu nhiên'],
                correct: 2,
                explanation: 'Phủ định của phủ định cho thấy phát triển diễn ra theo đường xoáy ốc đi lên.',
              },
            ],
            cards: [
              { front: 'Ba quy luật cơ bản của phép biện chứng duy vật là gì?', back: 'Lượng - chất; mâu thuẫn; phủ định của phủ định.' },
              { front: 'Quy luật lượng - chất nói về cách thức nào của sự phát triển?', back: 'Thay đổi về lượng dẫn đến thay đổi về chất và ngược lại.' },
              { front: 'Quy luật phủ định của phủ định chỉ ra khuynh hướng gì?', back: 'Phát triển theo đường xoáy ốc đi lên.' },
            ],
          },
        ],
      },
      {
        name: 'Lý luận nhận thức',
        concepts: [
          {
            name: 'Thực tiễn và vai trò của thực tiễn',
            lesson:
              'Thực tiễn là toàn bộ hoạt động vật chất có mục đích, mang tính lịch sử - xã hội của con người nhằm cải tạo tự nhiên và xã hội. Thực tiễn có vai trò là cơ sở, động lực, mục đích của nhận thức, đồng thời là tiêu chuẩn để kiểm tra chân lý.',
            questions: [
              {
                text: 'Thực tiễn là gì?',
                options: [
                  'Hoạt động tư duy thuần túy',
                  'Hoạt động vật chất có mục đích, mang tính lịch sử - xã hội nhằm cải tạo tự nhiên, xã hội',
                  'Chỉ hoạt động sản xuất kinh tế',
                  'Chỉ hoạt động nghiên cứu khoa học',
                ],
                correct: 1,
                explanation: 'Thực tiễn là hoạt động vật chất có mục đích, mang tính lịch sử - xã hội cải tạo tự nhiên, xã hội.',
              },
              {
                text: 'Thực tiễn đóng vai trò gì đối với nhận thức?',
                options: [
                  'Không liên quan đến nhận thức',
                  'Là cơ sở, động lực, mục đích và tiêu chuẩn kiểm tra chân lý',
                  'Chỉ là kết quả của nhận thức',
                  'Chỉ có vai trò trong khoa học tự nhiên',
                ],
                correct: 1,
                explanation: 'Thực tiễn là cơ sở, động lực, mục đích của nhận thức và là tiêu chuẩn của chân lý.',
              },
            ],
            cards: [
              { front: 'Thực tiễn là gì?', back: 'Hoạt động vật chất có mục đích, mang tính lịch sử - xã hội nhằm cải tạo tự nhiên và xã hội.' },
              { front: 'Vai trò của thực tiễn đối với nhận thức?', back: 'Là cơ sở, động lực, mục đích của nhận thức.' },
              { front: 'Tiêu chuẩn kiểm tra chân lý là gì?', back: 'Thực tiễn.' },
            ],
          },
          {
            name: 'Chân lý và tiêu chuẩn của chân lý',
            lesson:
              'Chân lý là tri thức phù hợp với hiện thực khách quan và được thực tiễn kiểm nghiệm. Chân lý có các tính chất: khách quan, tương đối, tuyệt đối và cụ thể. Thực tiễn là tiêu chuẩn duy nhất để kiểm tra tính chân lý của tri thức.',
            questions: [
              {
                text: 'Chân lý là gì?',
                options: [
                  'Mọi quan điểm cá nhân',
                  'Tri thức phù hợp với hiện thực khách quan, được thực tiễn kiểm nghiệm',
                  'Niềm tin được nhiều người chấp nhận',
                  'Lý thuyết chưa được kiểm chứng',
                ],
                correct: 1,
                explanation: 'Chân lý là tri thức phù hợp với hiện thực khách quan, được thực tiễn kiểm nghiệm.',
              },
              {
                text: 'Tiêu chuẩn duy nhất để kiểm tra chân lý là gì?',
                options: ['Số đông đồng ý', 'Thực tiễn', 'Logic hình thức', 'Quyền lực của người phát biểu'],
                correct: 1,
                explanation: 'Thực tiễn là tiêu chuẩn duy nhất để kiểm tra chân lý.',
              },
            ],
            cards: [
              { front: 'Chân lý có những tính chất gì?', back: 'Khách quan, tương đối, tuyệt đối, cụ thể.' },
              { front: 'Tiêu chuẩn kiểm tra chân lý?', back: 'Thực tiễn.' },
              { front: 'Chân lý khách quan nghĩa là gì?', back: 'Nội dung chân lý phản ánh đúng hiện thực, không phụ thuộc ý muốn chủ quan.' },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'Giải tích 1',
    chapters: [
      {
        name: 'Giới hạn và liên tục',
        concepts: [
          {
            name: 'Giới hạn dãy số và hàm số',
            lesson:
              'Giới hạn của dãy số (a_n) bằng L nếu với mọi ε>0 tồn tại N sao cho |a_n − L| < ε khi n > N. Giới hạn hàm số tại x0 mô tả xu hướng của f(x) khi x tiến gần x0. Giới hạn cơ bản: lim(x→0) sin(x)/x = 1.',
            questions: [
              {
                text: 'Giá trị của lim(x→0) sin(x)/x bằng bao nhiêu?',
                options: ['0', '1', '∞', 'Không tồn tại'],
                correct: 1,
                explanation: 'Đây là giới hạn cơ bản: lim(x→0) sin(x)/x = 1.',
              },
              {
                text: 'Nếu một dãy số hội tụ thì giới hạn của nó có tính chất gì?',
                options: ['Không duy nhất', 'Duy nhất', 'Luôn bằng 0', 'Luôn là số nguyên'],
                correct: 1,
                explanation: 'Giới hạn của một dãy hội tụ là duy nhất (nếu tồn tại).',
              },
            ],
            cards: [
              { front: 'Định nghĩa giới hạn dãy số bằng L?', back: 'Với mọi ε>0 tồn tại N sao cho |a_n−L|<ε khi n>N.' },
              { front: 'lim(x→0) sin(x)/x = ?', back: '1.' },
              { front: 'Giới hạn của dãy hội tụ có tính chất gì?', back: 'Duy nhất.' },
            ],
          },
          {
            name: 'Hàm số liên tục',
            lesson:
              'Hàm f liên tục tại x0 nếu lim(x→x0) f(x) = f(x0). Hàm liên tục trên đoạn đóng [a,b] đạt giá trị lớn nhất và nhỏ nhất (định lý Weierstrass) và nhận mọi giá trị trung gian giữa f(a) và f(b) (định lý giá trị trung gian).',
            questions: [
              {
                text: 'Định lý giá trị trung gian áp dụng cho hàm liên tục trên [a,b] khẳng định điều gì?',
                options: [
                  'Hàm luôn tăng',
                  'Hàm nhận mọi giá trị giữa f(a) và f(b)',
                  'Hàm có đạo hàm tại mọi điểm',
                  'Hàm không có cực trị',
                ],
                correct: 1,
                explanation: 'Hàm liên tục trên [a,b] nhận mọi giá trị trung gian giữa f(a) và f(b).',
              },
              {
                text: 'Hàm liên tục trên đoạn đóng [a,b] thì luôn?',
                options: [
                  'Không bị chặn',
                  'Đạt giá trị lớn nhất và nhỏ nhất trên đoạn đó',
                  'Không có nghiệm',
                  'Luôn là hàm hằng',
                ],
                correct: 1,
                explanation: 'Định lý Weierstrass: hàm liên tục trên [a,b] đạt GTLN, GTNN trên đoạn đó.',
              },
            ],
            cards: [
              { front: 'Hàm f liên tục tại x0 khi nào?', back: 'Khi lim(x→x0) f(x) = f(x0).' },
              { front: 'Định lý Weierstrass nói gì?', back: 'Hàm liên tục trên [a,b] đạt GTLN và GTNN trên đoạn đó.' },
              { front: 'Định lý giá trị trung gian nói gì?', back: 'Hàm liên tục trên [a,b] nhận mọi giá trị giữa f(a) và f(b).' },
            ],
          },
        ],
      },
      {
        name: 'Đạo hàm',
        concepts: [
          {
            name: 'Đạo hàm và ý nghĩa',
            lesson:
              'Đạo hàm f\'(x0) = lim(h→0) [f(x0+h) − f(x0)]/h biểu diễn hệ số góc của tiếp tuyến với đồ thị tại x0 và tốc độ thay đổi tức thời của hàm số tại điểm đó.',
            questions: [
              {
                text: 'Đạo hàm f\'(x0) biểu diễn ý nghĩa hình học nào?',
                options: [
                  'Diện tích dưới đồ thị tại x0',
                  'Hệ số góc của tiếp tuyến với đồ thị tại x0',
                  'Giá trị cực đại của hàm',
                  'Khoảng cách từ điểm đến gốc tọa độ',
                ],
                correct: 1,
                explanation: 'Đạo hàm tại x0 là hệ số góc của tiếp tuyến với đồ thị tại điểm đó.',
              },
              {
                text: 'Đạo hàm của một hàm hằng số bằng bao nhiêu?',
                options: ['Bằng chính hằng số đó', '0', '1', 'Không xác định'],
                correct: 1,
                explanation: 'Hàm hằng không thay đổi nên đạo hàm luôn bằng 0.',
              },
            ],
            cards: [
              { front: 'Định nghĩa đạo hàm f\'(x0)?', back: 'lim(h→0) [f(x0+h) − f(x0)]/h.' },
              { front: 'Ý nghĩa hình học của đạo hàm?', back: 'Hệ số góc của tiếp tuyến tại điểm đó.' },
              { front: 'Đạo hàm của hàm hằng số?', back: '0.' },
            ],
          },
          {
            name: 'Định lý giá trị trung bình',
            lesson:
              'Định lý Rolle: nếu f liên tục trên [a,b], khả vi trên (a,b) và f(a) = f(b), thì tồn tại c thuộc (a,b) sao cho f\'(c) = 0. Định lý Lagrange (giá trị trung bình): tồn tại c thuộc (a,b) sao cho f\'(c) = [f(b) − f(a)]/(b − a).',
            questions: [
              {
                text: 'Định lý Lagrange phát biểu điều gì?',
                options: [
                  'Luôn tồn tại c sao cho f\'(c) = 0',
                  'Tồn tại c sao cho f\'(c) = [f(b) − f(a)]/(b − a)',
                  'Hàm luôn đạt cực trị tại c',
                  'f(a) phải bằng f(b)',
                ],
                correct: 1,
                explanation: 'Lagrange: tồn tại c sao cho f\'(c) bằng độ dốc trung bình [f(b)−f(a)]/(b−a).',
              },
              {
                text: 'Điều kiện riêng của định lý Rolle so với Lagrange là gì?',
                options: ['f khả vi 2 lần', 'f(a) = f(b)', 'f liên tục tại vô cùng', 'f là hàm chẵn'],
                correct: 1,
                explanation: 'Rolle là trường hợp đặc biệt của Lagrange khi f(a) = f(b), kết luận f\'(c) = 0.',
              },
            ],
            cards: [
              { front: 'Định lý Rolle phát biểu gì?', back: 'Nếu f(a)=f(b) thì tồn tại c sao cho f\'(c)=0.' },
              { front: 'Định lý Lagrange phát biểu gì?', back: 'Tồn tại c sao cho f\'(c) = [f(b)−f(a)]/(b−a).' },
              { front: 'Rolle là trường hợp đặc biệt của định lý nào?', back: 'Định lý Lagrange (khi f(a)=f(b)).' },
            ],
          },
        ],
      },
      {
        name: 'Tích phân',
        concepts: [
          {
            name: 'Nguyên hàm và tích phân bất định',
            lesson:
              'Nguyên hàm F(x) của f(x) thỏa F\'(x) = f(x). Tích phân bất định ∫f(x)dx = F(x) + C. Công thức tích phân từng phần: ∫u dv = uv − ∫v du.',
            questions: [
              {
                text: 'Công thức tích phân từng phần là gì?',
                options: ['∫u dv = u + v', '∫u dv = uv − ∫v du', '∫u dv = ∫u.∫v', '∫u dv = u/v'],
                correct: 1,
                explanation: 'Công thức tích phân từng phần: ∫u dv = uv − ∫v du.',
              },
              {
                text: 'Nguyên hàm của hàm 1/x với x > 0 là gì?',
                options: ['x + C', '1/x² + C', 'ln x + C', 'e^x + C'],
                correct: 2,
                explanation: 'Nguyên hàm của 1/x (x>0) là ln x + C.',
              },
            ],
            cards: [
              { front: 'Nguyên hàm F(x) của f(x) thỏa điều gì?', back: 'F\'(x) = f(x).' },
              { front: 'Công thức tích phân từng phần?', back: '∫u dv = uv − ∫v du.' },
              { front: 'Nguyên hàm của 1/x (x>0)?', back: 'ln x + C.' },
            ],
          },
          {
            name: 'Tích phân xác định và ứng dụng',
            lesson:
              'Tích phân xác định ∫[a,b] f(x)dx tính diện tích giữa đồ thị f và trục Ox trên [a,b] khi f ≥ 0. Định lý cơ bản của giải tích liên hệ nguyên hàm và tích phân xác định: ∫[a,b] f(x)dx = F(b) − F(a), với F là một nguyên hàm của f.',
            questions: [
              {
                text: 'Định lý cơ bản của giải tích phát biểu công thức nào?',
                options: [
                  '∫[a,b] f(x)dx = F(a) − F(b)',
                  '∫[a,b] f(x)dx = F(b) − F(a)',
                  '∫[a,b] f(x)dx = F(b) + F(a)',
                  '∫[a,b] f(x)dx = F\'(b) − F\'(a)',
                ],
                correct: 1,
                explanation: 'Định lý cơ bản: ∫[a,b] f(x)dx = F(b) − F(a).',
              },
              {
                text: 'Khi f(x) ≥ 0 trên [a,b], ∫[a,b] f(x)dx biểu diễn đại lượng hình học nào?',
                options: [
                  'Chu vi của đồ thị',
                  'Diện tích giữa đồ thị f và trục Ox trên [a,b]',
                  'Độ dài cung của đồ thị',
                  'Hệ số góc trung bình',
                ],
                correct: 1,
                explanation: 'Tích phân xác định của hàm không âm biểu diễn diện tích dưới đồ thị.',
              },
            ],
            cards: [
              { front: 'Định lý cơ bản của giải tích?', back: '∫[a,b] f(x)dx = F(b) − F(a).' },
              { front: 'Ý nghĩa hình học của ∫[a,b] f(x)dx khi f≥0?', back: 'Diện tích giữa đồ thị f và trục Ox trên [a,b].' },
              { front: 'Tích phân xác định khác tích phân bất định ở điểm nào?', back: 'Tích phân xác định cho một số, tích phân bất định cho một họ hàm (+C).' },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'Giải tích 2',
    chapters: [
      {
        name: 'Hàm nhiều biến',
        concepts: [
          {
            name: 'Đạo hàm riêng và vi phân',
            lesson:
              'Đạo hàm riêng ∂f/∂x tính tốc độ thay đổi của f theo biến x khi các biến khác được giữ cố định. Vi phân toàn phần df = (∂f/∂x)dx + (∂f/∂y)dy xấp xỉ sự thay đổi của f khi x, y thay đổi một lượng nhỏ.',
            questions: [
              {
                text: 'Đạo hàm riêng ∂f/∂x đo đại lượng gì?',
                options: [
                  'Tốc độ thay đổi f theo cả x và y',
                  'Tốc độ thay đổi f theo x, các biến khác giữ cố định',
                  'Giá trị trung bình của f',
                  'Diện tích miền xác định của f',
                ],
                correct: 1,
                explanation: 'Đạo hàm riêng theo x đo tốc độ thay đổi f theo x khi các biến khác cố định.',
              },
              {
                text: 'Vi phân toàn phần df của f(x,y) là gì?',
                options: [
                  '∂f/∂x + ∂f/∂y',
                  '(∂f/∂x)dx + (∂f/∂y)dy',
                  '(∂f/∂x)·(∂f/∂y)',
                  'f(x,y)dx dy',
                ],
                correct: 1,
                explanation: 'Vi phân toàn phần: df = (∂f/∂x)dx + (∂f/∂y)dy.',
              },
            ],
            cards: [
              { front: 'Đạo hàm riêng ∂f/∂x đo gì?', back: 'Tốc độ thay đổi f theo x, các biến khác cố định.' },
              { front: 'Vi phân toàn phần df của f(x,y)?', back: '(∂f/∂x)dx + (∂f/∂y)dy.' },
              { front: 'Gradient ∇f có hướng gì?', back: 'Hướng f tăng nhanh nhất.' },
            ],
          },
          {
            name: 'Cực trị hàm nhiều biến',
            lesson:
              'Điều kiện cần để hàm f(x,y) đạt cực trị tại M0 là các đạo hàm riêng cấp 1 tại M0 bằng 0 (điểm dừng): ∂f/∂x = 0 và ∂f/∂y = 0. Dùng định thức Hessian (tiêu chuẩn D) để xác định đó là cực đại, cực tiểu hay điểm yên ngựa.',
            questions: [
              {
                text: 'Điều kiện cần để f(x,y) đạt cực trị tại M0 là gì?',
                options: [
                  '∂f/∂x = ∂f/∂y tại M0',
                  '∂f/∂x = 0 và ∂f/∂y = 0 tại M0',
                  'f(M0) = 0',
                  'f liên tục tại M0',
                ],
                correct: 1,
                explanation: 'Điều kiện cần: các đạo hàm riêng cấp 1 bằng 0 tại M0 (điểm dừng).',
              },
              {
                text: 'Tiêu chuẩn Hessian dùng để làm gì?',
                options: [
                  'Tìm miền xác định của hàm',
                  'Xác định điểm dừng là cực đại, cực tiểu hay điểm yên ngựa',
                  'Tính tích phân kép',
                  'Giải phương trình vi phân',
                ],
                correct: 1,
                explanation: 'Hessian (tiêu chuẩn D) phân loại điểm dừng thành cực đại/cực tiểu/yên ngựa.',
              },
            ],
            cards: [
              { front: 'Điều kiện cần để f(x,y) đạt cực trị tại M0?', back: '∂f/∂x = 0 và ∂f/∂y = 0 tại M0.' },
              { front: 'Dùng gì để phân loại điểm dừng?', back: 'Định thức Hessian (tiêu chuẩn D).' },
              { front: 'Điểm yên ngựa là gì?', back: 'Điểm dừng không phải cực đại cũng không phải cực tiểu.' },
            ],
          },
        ],
      },
      {
        name: 'Tích phân bội',
        concepts: [
          {
            name: 'Tích phân kép',
            lesson:
              'Tích phân kép ∬_D f(x,y) dxdy tính thể tích khối giới hạn bởi mặt z = f(x,y) và miền D trong mặt phẳng Oxy (khi f ≥ 0). Định lý Fubini cho phép chuyển tích phân kép thành tích phân lặp trên miền hình chữ nhật hoặc miền đơn giản.',
            questions: [
              {
                text: 'Định lý Fubini dùng để làm gì?',
                options: [
                  'Tính đạo hàm riêng',
                  'Chuyển tích phân kép thành tích phân lặp',
                  'Giải hệ phương trình tuyến tính',
                  'Tìm cực trị hàm nhiều biến',
                ],
                correct: 1,
                explanation: 'Fubini cho phép tính tích phân kép bằng cách lặp tích phân một biến.',
              },
              {
                text: 'Khi f(x,y) ≥ 0, ∬_D f(x,y) dxdy biểu diễn đại lượng nào?',
                options: [
                  'Diện tích miền D',
                  'Thể tích khối giữa mặt z=f(x,y) và miền D',
                  'Chu vi miền D',
                  'Độ dài đường cong biên D',
                ],
                correct: 1,
                explanation: 'Tích phân kép của hàm không âm là thể tích khối giữa đồ thị và miền D.',
              },
            ],
            cards: [
              { front: 'Ý nghĩa hình học của ∬_D f(x,y)dxdy khi f≥0?', back: 'Thể tích khối giữa mặt z=f(x,y) và miền D.' },
              { front: 'Định lý Fubini dùng để làm gì?', back: 'Chuyển tích phân kép thành tích phân lặp.' },
              { front: 'Tích phân kép trên miền D có diện tích 1, f=1 cho kết quả gì?', back: 'Diện tích của miền D.' },
            ],
          },
          {
            name: 'Tích phân bội ba',
            lesson:
              'Tích phân bội ba ∭_V f dV mở rộng tích phân kép sang không gian ba chiều, tính trên một khối V. Thường chuyển sang hệ tọa độ trụ hoặc tọa độ cầu để đơn giản hóa miền lấy tích phân khi V có tính đối xứng trục hoặc đối xứng tâm.',
            questions: [
              {
                text: 'Tích phân bội ba ∭_V dV (với f=1) cho kết quả gì?',
                options: ['Diện tích của V', 'Thể tích của khối V', 'Chu vi của V', 'Khối lượng riêng của V'],
                correct: 1,
                explanation: 'Khi f=1, tích phân bội ba bằng thể tích khối V.',
              },
              {
                text: 'Khi nào nên đổi sang tọa độ cầu khi tính tích phân bội ba?',
                options: [
                  'Khi miền V là hình hộp chữ nhật',
                  'Khi miền V có tính đối xứng tâm (ví dụ hình cầu)',
                  'Khi hàm f tuyến tính',
                  'Khi V là miền phẳng 2 chiều',
                ],
                correct: 1,
                explanation: 'Tọa độ cầu phù hợp khi miền tích phân có đối xứng tâm (ví dụ khối cầu).',
              },
            ],
            cards: [
              { front: 'Tích phân bội ba với f=1 cho đại lượng gì?', back: 'Thể tích khối V.' },
              { front: 'Khi nào dùng tọa độ trụ?', back: 'Khi miền V có đối xứng trục.' },
              { front: 'Khi nào dùng tọa độ cầu?', back: 'Khi miền V có đối xứng tâm (ví dụ hình cầu).' },
            ],
          },
        ],
      },
      {
        name: 'Phương trình vi phân',
        concepts: [
          {
            name: 'Phương trình vi phân cấp 1',
            lesson:
              'Phương trình vi phân tuyến tính cấp 1 dạng y\' + p(x)y = q(x) giải bằng thừa số tích phân μ(x) = e^∫p(x)dx. Phương trình tách biến y\' = f(x)g(y) giải bằng cách tách dy/g(y) = f(x)dx rồi lấy tích phân hai vế.',
            questions: [
              {
                text: 'Thừa số tích phân dùng để giải PT tuyến tính cấp 1 y\' + p(x)y = q(x) là gì?',
                options: ['μ(x) = p(x)', 'μ(x) = e^∫p(x)dx', 'μ(x) = ∫q(x)dx', 'μ(x) = q(x)/p(x)'],
                correct: 1,
                explanation: 'Thừa số tích phân chuẩn: μ(x) = e^∫p(x)dx.',
              },
              {
                text: 'Phương trình tách biến y\' = f(x)g(y) được giải bằng cách nào?',
                options: [
                  'Lấy đạo hàm hai vế',
                  'Tách dy/g(y) = f(x)dx rồi lấy tích phân hai vế',
                  'Đổi biến số phức',
                  'Dùng định thức Hessian',
                ],
                correct: 1,
                explanation: 'Tách biến: đưa về dy/g(y) = f(x)dx rồi tích phân hai vế.',
              },
            ],
            cards: [
              { front: 'Thừa số tích phân của y\'+p(x)y=q(x)?', back: 'μ(x) = e^∫p(x)dx.' },
              { front: 'Cách giải PT tách biến y\'=f(x)g(y)?', back: 'Tách dy/g(y)=f(x)dx rồi tích phân hai vế.' },
              { front: 'PT vi phân cấp 1 là PT chứa đạo hàm cấp mấy?', back: 'Cấp 1 (chỉ chứa y\').' },
            ],
          },
          {
            name: 'Phương trình vi phân tuyến tính cấp 2 hệ số hằng',
            lesson:
              'Phương trình ay\'\' + by\' + cy = 0 (a,b,c hằng số) giải qua phương trình đặc trưng aλ² + bλ + c = 0. Nghiệm tổng quát phụ thuộc dấu biệt thức Δ: Δ>0 cho hai nghiệm thực phân biệt, Δ=0 cho nghiệm kép, Δ<0 cho cặp nghiệm phức liên hợp.',
            questions: [
              {
                text: 'Phương trình đặc trưng của ay\'\'+by\'+cy=0 là gì?',
                options: ['ay+by+c=0', 'aλ²+bλ+c=0', 'aλ+bλ²+c=0', 'a+b+c=0'],
                correct: 1,
                explanation: 'Phương trình đặc trưng: aλ² + bλ + c = 0.',
              },
              {
                text: 'Khi biệt thức Δ<0, nghiệm của phương trình đặc trưng là gì?',
                options: [
                  'Hai nghiệm thực phân biệt',
                  'Một nghiệm kép',
                  'Cặp nghiệm phức liên hợp',
                  'Vô nghiệm',
                ],
                correct: 2,
                explanation: 'Δ<0: phương trình đặc trưng có cặp nghiệm phức liên hợp.',
              },
            ],
            cards: [
              { front: 'Phương trình đặc trưng của ay\'\'+by\'+cy=0?', back: 'aλ²+bλ+c=0.' },
              { front: 'Δ>0 cho loại nghiệm nào?', back: 'Hai nghiệm thực phân biệt.' },
              { front: 'Δ=0 cho loại nghiệm nào?', back: 'Nghiệm kép.' },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'Đại số tuyến tính',
    chapters: [
      {
        name: 'Ma trận và định thức',
        concepts: [
          {
            name: 'Ma trận và các phép toán',
            lesson:
              'Ma trận là một bảng số hình chữ nhật kích thước m×n. Các phép toán cơ bản: cộng hai ma trận cùng kích thước, nhân một ma trận với một số, nhân hai ma trận (A kích thước m×n nhân B kích thước n×p được ma trận C kích thước m×p). Ma trận chuyển vị A^T hoán đổi hàng thành cột.',
            questions: [
              {
                text: 'Ma trận A kích thước m×n nhân với ma trận B kích thước n×p cho ra ma trận kích thước nào?',
                options: ['m×p', 'n×n', 'p×m', 'm×n'],
                correct: 0,
                explanation: 'Nhân ma trận A(m×n) với B(n×p) cho ma trận kích thước m×p.',
              },
              {
                text: 'Ma trận chuyển vị A^T được tạo ra bằng cách nào?',
                options: [
                  'Nhân mọi phần tử với -1',
                  'Hoán đổi hàng thành cột của A',
                  'Lấy nghịch đảo từng phần tử',
                  'Cộng A với ma trận đơn vị',
                ],
                correct: 1,
                explanation: 'Chuyển vị hoán đổi hàng thành cột: (A^T)_ij = A_ji.',
              },
            ],
            cards: [
              { front: 'Điều kiện nhân được hai ma trận A, B?', back: 'Số cột của A bằng số hàng của B.' },
              { front: 'Kích thước của A(m×n)·B(n×p)?', back: 'm×p.' },
              { front: 'Ma trận chuyển vị A^T là gì?', back: 'Ma trận có (A^T)_ij = A_ji (hoán đổi hàng - cột).' },
            ],
          },
          {
            name: 'Định thức',
            lesson:
              'Định thức det(A) của ma trận vuông A đặc trưng cho tính khả nghịch: A khả nghịch khi và chỉ khi det(A) ≠ 0. Với ma trận 2×2 [[a,b],[c,d]], det = ad − bc. Định thức có thể tính bằng khai triển Laplace theo hàng hoặc cột.',
            questions: [
              {
                text: 'Ma trận vuông A khả nghịch khi và chỉ khi?',
                options: ['det(A) = 0', 'det(A) ≠ 0', 'A đối xứng', 'A là ma trận đơn vị'],
                correct: 1,
                explanation: 'A khả nghịch khi và chỉ khi det(A) ≠ 0.',
              },
              {
                text: 'Định thức của ma trận [[2,3],[1,4]] bằng bao nhiêu?',
                options: ['5', '8', '11', '2'],
                correct: 0,
                explanation: 'det = 2·4 − 3·1 = 8 − 3 = 5.',
              },
            ],
            cards: [
              { front: 'A khả nghịch khi nào?', back: 'Khi det(A) ≠ 0.' },
              { front: 'Định thức ma trận 2×2 [[a,b],[c,d]]?', back: 'ad − bc.' },
              { front: 'Phương pháp khai triển định thức theo hàng/cột gọi là gì?', back: 'Khai triển Laplace.' },
            ],
          },
        ],
      },
      {
        name: 'Hệ phương trình tuyến tính',
        concepts: [
          {
            name: 'Hạng ma trận và định lý Kronecker–Capelli',
            lesson:
              'Hạng (rank) của ma trận là số hàng (hoặc cột) độc lập tuyến tính tối đa. Định lý Kronecker–Capelli: hệ Ax = b có nghiệm khi và chỉ khi rank(A) = rank(A|b); hệ có vô số nghiệm nếu hạng đó nhỏ hơn số ẩn, có nghiệm duy nhất nếu hạng bằng số ẩn.',
            questions: [
              {
                text: 'Hệ Ax = b có nghiệm khi và chỉ khi?',
                options: [
                  'rank(A) > rank(A|b)',
                  'rank(A) = rank(A|b)',
                  'det(A) = 0',
                  'A là ma trận vuông',
                ],
                correct: 1,
                explanation: 'Định lý Kronecker–Capelli: hệ có nghiệm khi rank(A) = rank(A|b).',
              },
              {
                text: 'Khi rank(A) = rank(A|b) nhỏ hơn số ẩn, hệ có bao nhiêu nghiệm?',
                options: ['Vô nghiệm', 'Nghiệm duy nhất', 'Vô số nghiệm', 'Đúng 2 nghiệm'],
                correct: 2,
                explanation: 'Hạng nhỏ hơn số ẩn (và hệ có nghiệm) nghĩa là có ẩn tự do → vô số nghiệm.',
              },
            ],
            cards: [
              { front: 'Định lý Kronecker–Capelli nói gì?', back: 'Hệ Ax=b có nghiệm khi và chỉ khi rank(A) = rank(A|b).' },
              { front: 'Hạng ma trận là gì?', back: 'Số hàng (cột) độc lập tuyến tính tối đa.' },
              { front: 'Khi rank(A)=rank(A|b) < số ẩn thì hệ có bao nhiêu nghiệm?', back: 'Vô số nghiệm.' },
            ],
          },
          {
            name: 'Phương pháp khử Gauss',
            lesson:
              'Phương pháp khử Gauss biến đổi ma trận mở rộng [A|b] về dạng bậc thang bằng các phép biến đổi hàng sơ cấp (đổi chỗ hai hàng, nhân một hàng với số khác 0, cộng bội của một hàng vào hàng khác), sau đó giải ngược (back-substitution) để tìm nghiệm.',
            questions: [
              {
                text: 'Phương pháp Gauss biến đổi ma trận mở rộng về dạng nào?',
                options: ['Dạng chéo', 'Dạng bậc thang', 'Dạng đơn vị', 'Dạng đối xứng'],
                correct: 1,
                explanation: 'Gauss đưa [A|b] về dạng bậc thang, sau đó giải ngược.',
              },
              {
                text: 'Phép biến đổi hàng sơ cấp KHÔNG bao gồm thao tác nào sau đây?',
                options: [
                  'Đổi chỗ hai hàng',
                  'Nhân một hàng với số khác 0',
                  'Cộng bội của một hàng vào hàng khác',
                  'Nhân hai hàng với nhau',
                ],
                correct: 3,
                explanation: '"Nhân hai hàng với nhau" không phải là phép biến đổi hàng sơ cấp hợp lệ.',
              },
            ],
            cards: [
              { front: 'Gauss đưa ma trận mở rộng về dạng gì?', back: 'Dạng bậc thang.' },
              { front: 'Ba phép biến đổi hàng sơ cấp là gì?', back: 'Đổi chỗ hai hàng; nhân một hàng với số khác 0; cộng bội của một hàng vào hàng khác.' },
              { front: 'Bước cuối của phương pháp Gauss gọi là gì?', back: 'Giải ngược (back-substitution).' },
            ],
          },
        ],
      },
      {
        name: 'Giá trị riêng và chéo hóa',
        concepts: [
          {
            name: 'Giá trị riêng, vectơ riêng',
            lesson:
              'λ là giá trị riêng của ma trận vuông A nếu tồn tại vectơ v ≠ 0 (vectơ riêng) sao cho Av = λv. Các giá trị riêng λ thỏa phương trình đặc trưng det(A − λI) = 0.',
            questions: [
              {
                text: 'λ là giá trị riêng của A nếu tồn tại vectơ v ≠ 0 thỏa điều gì?',
                options: ['Av = v', 'Av = λv', 'Av = 0', 'Av = A'],
                correct: 1,
                explanation: 'Định nghĩa giá trị riêng: Av = λv với v ≠ 0.',
              },
              {
                text: 'Giá trị riêng λ của A thỏa phương trình nào?',
                options: ['det(A) = λ', 'det(A − λI) = 0', 'det(A + λI) = 0', 'trace(A) = λ'],
                correct: 1,
                explanation: 'Phương trình đặc trưng: det(A − λI) = 0.',
              },
            ],
            cards: [
              { front: 'Định nghĩa giá trị riêng, vectơ riêng?', back: 'λ, v≠0 thỏa Av = λv.' },
              { front: 'Phương trình đặc trưng để tìm giá trị riêng?', back: 'det(A − λI) = 0.' },
              { front: 'Vectơ riêng ứng với λ có tính chất gì?', back: 'Av = λv, v khác vectơ không.' },
            ],
          },
          {
            name: 'Chéo hóa ma trận',
            lesson:
              'Ma trận vuông A (cấp n) chéo hóa được nếu tồn tại ma trận khả nghịch P sao cho P⁻¹AP là ma trận chéo. Điều này xảy ra khi và chỉ khi A có đủ n vectơ riêng độc lập tuyến tính.',
            questions: [
              {
                text: 'Ma trận A chéo hóa được khi và chỉ khi?',
                options: [
                  'A là ma trận đối xứng',
                  'A có đủ n vectơ riêng độc lập tuyến tính',
                  'det(A) = 0',
                  'A khả nghịch',
                ],
                correct: 1,
                explanation: 'A chéo hóa được khi có đủ n vectơ riêng độc lập tuyến tính.',
              },
              {
                text: 'Nếu A chéo hóa được, P⁻¹AP có dạng gì?',
                options: ['Ma trận đơn vị', 'Ma trận chéo', 'Ma trận tam giác trên', 'Ma trận không'],
                correct: 1,
                explanation: 'Khi A chéo hóa được, P⁻¹AP là một ma trận chéo (các phần tử trên đường chéo là giá trị riêng).',
              },
            ],
            cards: [
              { front: 'Điều kiện để A chéo hóa được?', back: 'A có đủ n vectơ riêng độc lập tuyến tính.' },
              { front: 'P⁻¹AP có dạng gì khi A chéo hóa được?', back: 'Ma trận chéo (đường chéo là các giá trị riêng).' },
              { front: 'Ma trận P trong phép chéo hóa gồm cột là gì?', back: 'Các vectơ riêng của A.' },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'Xác suất thống kê',
    chapters: [
      {
        name: 'Xác suất cơ bản',
        concepts: [
          {
            name: 'Biến cố và xác suất',
            lesson:
              'Xác suất P(A) đo khả năng xảy ra biến cố A, với 0 ≤ P(A) ≤ 1. Công thức cộng xác suất: P(A∪B) = P(A) + P(B) − P(A∩B). Hai biến cố A, B độc lập khi và chỉ khi P(A∩B) = P(A)·P(B).',
            questions: [
              {
                text: 'Công thức cộng xác suất P(A∪B) là gì?',
                options: [
                  'P(A) + P(B)',
                  'P(A) + P(B) − P(A∩B)',
                  'P(A)·P(B)',
                  'P(A) − P(B)',
                ],
                correct: 1,
                explanation: 'Công thức cộng: P(A∪B) = P(A) + P(B) − P(A∩B).',
              },
              {
                text: 'A và B độc lập khi và chỉ khi?',
                options: [
                  'P(A∩B) = 0',
                  'P(A∩B) = P(A) + P(B)',
                  'P(A∩B) = P(A)·P(B)',
                  'P(A) = P(B)',
                ],
                correct: 2,
                explanation: 'Hai biến cố độc lập khi P(A∩B) = P(A)·P(B).',
              },
            ],
            cards: [
              { front: 'Khoảng giá trị của xác suất P(A)?', back: '0 ≤ P(A) ≤ 1.' },
              { front: 'Công thức cộng xác suất?', back: 'P(A∪B) = P(A) + P(B) − P(A∩B).' },
              { front: 'Điều kiện A, B độc lập?', back: 'P(A∩B) = P(A)·P(B).' },
            ],
          },
          {
            name: 'Xác suất có điều kiện và công thức Bayes',
            lesson:
              'Xác suất có điều kiện P(A|B) = P(A∩B)/P(B) (với P(B) > 0). Công thức Bayes: P(A|B) = P(B|A)·P(A)/P(B), dùng để cập nhật xác suất của A khi có thêm thông tin B.',
            questions: [
              {
                text: 'Công thức xác suất có điều kiện P(A|B) là gì?',
                options: [
                  'P(A)·P(B)',
                  'P(A∩B)/P(B)',
                  'P(A∪B)/P(B)',
                  'P(B)/P(A)',
                ],
                correct: 1,
                explanation: 'P(A|B) = P(A∩B)/P(B), với P(B) > 0.',
              },
              {
                text: 'Công thức Bayes dùng để làm gì?',
                options: [
                  'Tính kỳ vọng của biến ngẫu nhiên',
                  'Cập nhật xác suất của A khi có thêm thông tin B',
                  'Tính phương sai',
                  'Tính hạng ma trận',
                ],
                correct: 1,
                explanation: 'Bayes cho phép cập nhật P(A) thành P(A|B) khi quan sát thêm B.',
              },
            ],
            cards: [
              { front: 'Công thức xác suất có điều kiện?', back: 'P(A|B) = P(A∩B)/P(B).' },
              { front: 'Công thức Bayes?', back: 'P(A|B) = P(B|A)·P(A)/P(B).' },
              { front: 'Công thức Bayes dùng để làm gì?', back: 'Cập nhật xác suất khi có thêm thông tin mới.' },
            ],
          },
        ],
      },
      {
        name: 'Biến ngẫu nhiên',
        concepts: [
          {
            name: 'Biến ngẫu nhiên rời rạc',
            lesson:
              'Biến ngẫu nhiên rời rạc X nhận hữu hạn hoặc đếm được giá trị, mô tả bằng bảng phân phối xác suất P(X = x_i). Kỳ vọng E(X) = Σ x_i·P(X=x_i); phương sai Var(X) = E(X²) − [E(X)]².',
            questions: [
              {
                text: 'Công thức tính kỳ vọng E(X) của biến ngẫu nhiên rời rạc X là gì?',
                options: [
                  'Σ x_i',
                  'Σ x_i·P(X=x_i)',
                  'max(x_i)',
                  'P(X=0)',
                ],
                correct: 1,
                explanation: 'E(X) = Σ x_i·P(X=x_i).',
              },
              {
                text: 'Công thức tính phương sai Var(X) là gì?',
                options: [
                  'E(X²) − [E(X)]²',
                  'E(X)²',
                  'E(X) − E(X²)',
                  'Σ x_i²',
                ],
                correct: 0,
                explanation: 'Var(X) = E(X²) − [E(X)]².',
              },
            ],
            cards: [
              { front: 'Bảng phân phối xác suất mô tả điều gì?', back: 'Xác suất P(X=x_i) ứng với mỗi giá trị x_i của X.' },
              { front: 'Công thức kỳ vọng E(X)?', back: 'Σ x_i·P(X=x_i).' },
              { front: 'Công thức phương sai Var(X)?', back: 'E(X²) − [E(X)]².' },
            ],
          },
          {
            name: 'Biến ngẫu nhiên liên tục',
            lesson:
              'Biến ngẫu nhiên liên tục X có hàm mật độ xác suất f(x) ≥ 0 với ∫(-∞,∞) f(x)dx = 1. Xác suất P(a ≤ X ≤ b) = ∫[a,b] f(x)dx. Kỳ vọng E(X) = ∫ x·f(x)dx.',
            questions: [
              {
                text: 'Hàm mật độ xác suất f(x) của biến ngẫu nhiên liên tục thỏa điều kiện nào?',
                options: [
                  'f(x) ≥ 0 và tổng f(x) bằng 1',
                  'f(x) ≥ 0 và ∫(-∞,∞) f(x)dx = 1',
                  'f(x) ≤ 0 luôn',
                  'f(x) chỉ nhận giá trị nguyên',
                ],
                correct: 1,
                explanation: 'f(x) ≥ 0 và tích phân trên toàn trục bằng 1.',
              },
              {
                text: 'P(a ≤ X ≤ b) của biến ngẫu nhiên liên tục được tính bằng?',
                options: ['f(b) − f(a)', '∫[a,b] f(x)dx', 'f(a)·f(b)', 'b − a'],
                correct: 1,
                explanation: 'P(a≤X≤b) = ∫[a,b] f(x)dx.',
              },
            ],
            cards: [
              { front: 'Điều kiện của hàm mật độ f(x)?', back: 'f(x) ≥ 0 và ∫(-∞,∞) f(x)dx = 1.' },
              { front: 'Công thức P(a≤X≤b)?', back: '∫[a,b] f(x)dx.' },
              { front: 'Công thức kỳ vọng biến liên tục?', back: 'E(X) = ∫ x·f(x)dx.' },
            ],
          },
        ],
      },
      {
        name: 'Các phân phối quan trọng',
        concepts: [
          {
            name: 'Phân phối nhị thức và Poisson',
            lesson:
              'Phân phối nhị thức B(n,p) mô tả số lần thành công trong n phép thử Bernoulli độc lập: P(X=k) = C(n,k)·p^k·(1−p)^(n−k). Phân phối Poisson với tham số λ thường dùng để xấp xỉ phân phối nhị thức khi n lớn, p nhỏ (λ = np).',
            questions: [
              {
                text: 'Công thức xác suất của phân phối nhị thức B(n,p) là gì?',
                options: [
                  'P(X=k) = C(n,k)·p^k·(1−p)^(n−k)',
                  'P(X=k) = p^k',
                  'P(X=k) = n·p',
                  'P(X=k) = λ^k·e^(-λ)/k!',
                ],
                correct: 0,
                explanation: 'Công thức nhị thức: P(X=k) = C(n,k)p^k(1-p)^(n-k).',
              },
              {
                text: 'Phân phối Poisson thường dùng để xấp xỉ phân phối nhị thức trong trường hợp nào?',
                options: ['n nhỏ, p lớn', 'n lớn, p nhỏ (λ=np)', 'n = p', 'Không bao giờ xấp xỉ được'],
                correct: 1,
                explanation: 'Poisson xấp xỉ nhị thức tốt khi n lớn, p nhỏ, với λ = np.',
              },
            ],
            cards: [
              { front: 'Công thức xác suất phân phối nhị thức B(n,p)?', back: 'P(X=k) = C(n,k)p^k(1−p)^(n−k).' },
              { front: 'Khi nào Poisson xấp xỉ nhị thức tốt?', back: 'Khi n lớn, p nhỏ, với λ=np.' },
              { front: 'Công thức xác suất Poisson(λ)?', back: 'P(X=k) = λ^k·e^(-λ)/k!.' },
            ],
          },
          {
            name: 'Phân phối chuẩn',
            lesson:
              'Phân phối chuẩn N(μ, σ²) có hàm mật độ hình chuông đối xứng qua giá trị trung bình μ. Quy tắc 68-95-99.7: khoảng μ±σ, μ±2σ, μ±3σ lần lượt chứa khoảng 68%, 95%, 99.7% giá trị của X.',
            questions: [
              {
                text: 'Đồ thị hàm mật độ của phân phối chuẩn N(μ,σ²) có hình dạng và đối xứng như thế nào?',
                options: [
                  'Hình chữ nhật, không đối xứng',
                  'Hình chuông, đối xứng qua μ',
                  'Đường thẳng tăng dần',
                  'Hình tam giác, đối xứng qua 0',
                ],
                correct: 1,
                explanation: 'Phân phối chuẩn có đồ thị hình chuông, đối xứng qua trung bình μ.',
              },
              {
                text: 'Theo quy tắc 68-95-99.7, khoảng μ±2σ chứa khoảng bao nhiêu phần trăm giá trị?',
                options: ['68%', '95%', '99.7%', '50%'],
                correct: 1,
                explanation: 'Khoảng μ±2σ chứa khoảng 95% giá trị của phân phối chuẩn.',
              },
            ],
            cards: [
              { front: 'Đồ thị phân phối chuẩn có hình dạng gì?', back: 'Hình chuông, đối xứng qua trung bình μ.' },
              { front: 'Khoảng μ±σ chứa khoảng bao nhiêu % giá trị?', back: 'Khoảng 68%.' },
              { front: 'Khoảng μ±3σ chứa khoảng bao nhiêu % giá trị?', back: 'Khoảng 99.7%.' },
            ],
          },
        ],
      },
    ],
  },
];

async function main() {
  await connectDB();

  // -----------------------------------------------------------------------------------------
  // Step 1: accounts — full roster of states (active, locked, mastery-full, today/overdue
  // sessions, completed goal, expired goal).
  // -----------------------------------------------------------------------------------------
  const passwordHash = await bcrypt.hash(SEED_PASSWORD, 10);
  const users = {};
  for (const acc of ACCOUNTS) {
    // eslint-disable-next-line no-await-in-loop
    const u = await User.findOneAndUpdate(
      { email: acc.email },
      {
        email: acc.email,
        passwordHash,
        fullName: acc.fullName,
        role: acc.role,
        isActive: acc.isActive !== undefined ? acc.isActive : true,
        lockReason: acc.lockReason || null,
        lockedAt: acc.lockedAt || null,
        emailVerified: true,
        streak: { current: 0, longest: 0, lastActiveDate: null },
        badges: [],
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    users[acc.email] = u;
    console.log(`Tài khoản sẵn sàng: ${acc.email} / ${SEED_PASSWORD} (${acc.role}${acc.isActive === false ? ', LOCKED' : ''})`);
  }
  const admin = users['admin@navilearn.local'];
  const studentMain = users['student@navilearn.local'];
  const svB = users['sv.b@navilearn.local'];
  const svC = users['sv.c@navilearn.local'];
  const svLocked = users['sv.locked@navilearn.local'];
  const svD = users['sv.d@navilearn.local'];
  const svE = users['sv.e@navilearn.local'];
  const svF = users['sv.f@navilearn.local'];
  const svG = users['sv.g@navilearn.local'];

  // Streak/badges for the core demo account so the dashboard shows non-zero progress.
  studentMain.streak = { current: 5, longest: 12, lastActiveDate: new Date().toISOString().slice(0, 10) };
  studentMain.badges = [
    { code: 'STREAK_3', name: 'Khởi động bền bỉ', thresholdDays: 3, earnedAt: dayShift(-6) },
    { code: 'STREAK_7', name: 'Tuần lễ vàng', thresholdDays: 7, earnedAt: dayShift(-1) },
  ];
  await studentMain.save();

  // -----------------------------------------------------------------------------------------
  // Step 2: wipe all previous learning data so stale/broken subjects (seen in the UI as blank
  // "Môn học" cards) can't linger alongside the new, consistent dataset.
  // -----------------------------------------------------------------------------------------
  console.log('Đang xóa dữ liệu học tập cũ...');
  await Promise.all([
    Concept.deleteMany({}),
    LessonItem.deleteMany({}),
    QuestionItem.deleteMany({}),
    FlashcardDeckItem.deleteMany({}),
    FlashcardItem.deleteMany({}),
    CardState.deleteMany({}),
    PlanTemplateItem.deleteMany({}),
    PlanningGoal.deleteMany({}),
    PlanningItem.deleteMany({}),
    MasteryItem.deleteMany({}),
    WrongItem.deleteMany({}),
    NotificationItem.deleteMany({}),
    StudentSubjectItem.deleteMany({}),
    AssetItem.deleteMany({}),
    StudentDocumentItem.deleteMany({}),
    // Stale "Câu hỏi nhanh (auto)" / independent-check / placement configs from earlier manual
    // testing — all shared one generic title regardless of subject, which is exactly what made
    // the "Trắc nghiệm luyện tập" list unreadable. Wiped so the list only shows fresh, correctly
    // subject-scoped practice attempts created against the new question bank below.
    AssessmentConfigItem.deleteMany({}),
    AssessmentItem.deleteMany({}),
  ]);

  // -----------------------------------------------------------------------------------------
  // Step 3: rebuild 5 full subjects — Concept tree, lessons, questions, flashcard decks/cards.
  // -----------------------------------------------------------------------------------------
  console.log('Đang tạo 5 môn học đầy đủ...');
  const subjectDocs = [];
  const allQuestionsByConcept = {}; // conceptId -> [QuestionItem]
  const allLessonsByConcept = {};
  const allDecksByChapter = {};

  for (const [sIdx, subj] of SUBJECTS.entries()) {
    // eslint-disable-next-line no-await-in-loop
    const subjectConcept = await Concept.create({
      owner: admin._id,
      name: subj.name,
      description: `Môn học ${subj.name} — lộ trình ôn tập đầy đủ.`,
      order: sIdx + 1,
      status: 'active',
      parentConcept: null,
    });
    subjectDocs.push({ meta: subj, doc: subjectConcept, chapters: [] });
    const flatConcepts = []; // every concept of this subject, in chapter order — used below to
    // build a real multi-branch knowledge-map graph instead of one isolated chain per chapter.

    for (const [cIdx, chap] of subj.chapters.entries()) {
      // eslint-disable-next-line no-await-in-loop
      const chapterConcept = await Concept.create({
        owner: admin._id,
        name: chap.name,
        order: cIdx + 1,
        status: 'active',
        parentConcept: subjectConcept._id,
      });

      // eslint-disable-next-line no-await-in-loop
      const deck = await FlashcardDeckItem.create({
        title: `${chap.name} — thẻ ôn tập`,
        concept: chapterConcept._id,
        description: `Bộ thẻ ghi nhớ cho chương "${chap.name}" (${subj.name}).`,
        status: 'active',
      });
      allDecksByChapter[chapterConcept._id.toString()] = deck;

      const chapterInfo = { doc: chapterConcept, concepts: [], deckId: deck._id };
      subjectDocs[sIdx].chapters.push(chapterInfo);

      for (const [kIdx, concept] of chap.concepts.entries()) {
        // eslint-disable-next-line no-await-in-loop
        const conceptDoc = await Concept.create({
          owner: admin._id,
          name: concept.name,
          order: kIdx + 1,
          status: 'active',
          parentConcept: chapterConcept._id,
        });
        chapterInfo.concepts.push({ meta: concept, doc: conceptDoc });
        flatConcepts.push(conceptDoc);

        // eslint-disable-next-line no-await-in-loop
        const lessonDoc = await LessonItem.create({
          title: concept.name,
          concept: conceptDoc._id,
          objectives: [`Hiểu và trình bày được nội dung: ${concept.name}`],
          theoryContent: concept.lesson,
          estimatedMinutes: 45,
          status: 'published',
        });
        allLessonsByConcept[conceptDoc._id.toString()] = lessonDoc;

        const qDocs = [];
        for (const q of concept.questions) {
          qDocs.push({
            owner: admin._id,
            concept: conceptDoc._id,
            type: 'mcq',
            text: q.text,
            options: q.options.map((text, idx) => ({ text, isCorrect: idx === q.correct })),
            referenceAnswer: q.explanation,
            difficulty: 'medium',
            points: 10,
            status: 'active',
          });
        }
        // eslint-disable-next-line no-await-in-loop
        const createdQuestions = await QuestionItem.insertMany(qDocs);
        allQuestionsByConcept[conceptDoc._id.toString()] = createdQuestions;

        const cardDocs = concept.cards.map((c) => ({
          deck: deck._id,
          front: c.front,
          back: c.back,
          status: 'active',
        }));
        // eslint-disable-next-line no-await-in-loop
        await FlashcardItem.insertMany(cardDocs);
      }
    }

    // Wire a real multi-branch knowledge-map graph across the 6 concepts of this subject
    // (2 per chapter). A single chain (A->B->C->D->E->F) still lays out as one straight line
    // because every node sits at its own depth — a real "network" look needs actual width: two
    // nodes sharing the same depth (a fork) that later converge on one node (a merge), repeated
    // so the map has two forks and two merges instead of one long corridor.
    //   depth0: f0 (root)
    //   depth1: f1, f2 — both fork directly off f0 (parallel branches, not off each other)
    //   depth2: f3 — merges f1 + f2 back together
    //   depth3: f4, f5 — both fork off f3 (second fork)
    // `related` is the model's separate non-gating DAG (dashed "bypass" — "just relevant
    // context", never blocks unlocking) — used here for long cross-branch references.
    const [f0, f1, f2, f3, f4, f5] = flatConcepts;
    const graphEdges = [
      { node: f0, prerequisites: [], related: [] },
      { node: f1, prerequisites: [f0._id], related: [f2._id] },
      { node: f2, prerequisites: [f0._id], related: [f1._id] },
      { node: f3, prerequisites: [f1._id, f2._id], related: [] },
      { node: f4, prerequisites: [f3._id], related: [f5._id] },
      { node: f5, prerequisites: [f3._id], related: [f0._id] },
    ];
    for (const edge of graphEdges) {
      // eslint-disable-next-line no-await-in-loop
      await Concept.updateOne(
        { _id: edge.node._id },
        { $set: { prerequisites: edge.prerequisites, related: edge.related } },
      );
    }
  }

  // -----------------------------------------------------------------------------------------
  // Step 4: one published plan-template per subject, covering every chapter/concept.
  // -----------------------------------------------------------------------------------------
  console.log('Đang tạo mẫu lộ trình (plan-template) cho từng môn...');
  const templatesBySubject = {};
  for (const subject of subjectDocs) {
    const steps = [];
    let seq = 1;
    for (const [chIdx, chap] of subject.chapters.entries()) {
      const tier = chIdx === 0 ? 'core' : chIdx === 1 ? 'standard' : 'extended';
      for (const concept of chap.concepts) {
        const lesson = allLessonsByConcept[concept.doc._id.toString()];
        const questions = allQuestionsByConcept[concept.doc._id.toString()];
        steps.push({
          dayOffset: seq,
          durationMin: 60,
          title: concept.meta.name,
          chapterTitle: chap.doc.name,
          priorityTier: tier,
          theoryContent: concept.meta.lesson,
          objectives: [`Hiểu và vận dụng được: ${concept.meta.name}`],
          questions: questions.map((q) => q._id),
          lessonId: lesson._id,
        });
        seq += 1;
      }
    }
    // eslint-disable-next-line no-await-in-loop
    const template = await PlanTemplateItem.create({
      title: `Ôn thi ${subject.meta.name} — lộ trình đầy đủ`,
      description: `Lộ trình ôn tập đầy đủ cho môn ${subject.meta.name}, phủ toàn bộ ${subject.chapters.length} chương.`,
      concept: subject.doc._id,
      steps,
      status: 'published',
      version: 1,
      publishedAt: new Date(),
      changeLog: 'Phiên bản seed đầy đủ.',
    });
    templatesBySubject[subject.doc._id.toString()] = template;
  }

  // -----------------------------------------------------------------------------------------
  // Step 5: admin asset per subject + student personal document, covering document roles and
  // processing statuses.
  // -----------------------------------------------------------------------------------------
  console.log('Đang tạo tài liệu (asset/document) từ file thật...');
  // Real fixture files from test/test-files — each has genuine content (or a genuine lack of it,
  // for SCAN.pdf/BAD.pdf) so the document preview feature shows something real to look at instead
  // of fake stub text.
  const subjectAssetFiles = [
    { src: 'SYL.pdf', role: 'SYLLABUS', label: 'Đề cương ôn tập', extractOk: true },
    { src: 'EXAM.pdf', role: 'PAST_EXAM', label: 'Đề thi tham khảo', extractOk: true },
    { src: 'X.docx', role: 'SUPPLEMENT', label: 'Tài liệu bổ sung', extractOk: true },
    { src: 'X.txt', role: 'EXERCISES', label: 'Bài tập tham khảo', extractOk: true },
    { src: 'SCAN.pdf', role: 'SLIDES', label: 'Slide bài giảng (bản scan)', extractOk: false },
  ];
  for (const [idx, subject] of subjectDocs.entries()) {
    const f = subjectAssetFiles[idx % subjectAssetFiles.length];
    const destName = `${idx + 1}_${f.src}`;
    const size = copyTestFile('assets', f.src, destName);
    // eslint-disable-next-line no-await-in-loop
    await AssetItem.create({
      title: `${f.label} — ${subject.meta.name}`,
      concept: subject.doc._id,
      assetType: 'document',
      documentRole: f.role,
      fileUrl: `/uploads/assets/${destName}`,
      originalName: f.src,
      mimeType: mimeFor(f.src),
      sizeBytes: size,
      description: `${f.label} cho môn ${subject.meta.name} (tệp mẫu thật để xem bản preview).`,
      studentVisible: true,
      status: 'active',
      processingStatus: f.extractOk ? 'processed' : 'error',
    });
  }

  const personalDocFiles = [
    { src: 'SYL.pdf', role: 'SYLLABUS', status: 'READY' },
    { src: 'EXAM.pdf', role: 'PAST_EXAM', status: 'READY' },
    { src: 'X.docx', role: 'SUPPLEMENT', status: 'READY' },
    { src: 'X.txt', role: 'EXERCISES', status: 'READY' },
    { src: 'SCAN.pdf', role: 'SLIDES', status: 'FAILED_NO_TEXT' },
    { src: 'BAD.pdf', role: 'SUPPLEMENT', status: 'FAILED_NO_TEXT' },
  ];
  for (const [idx, f] of personalDocFiles.entries()) {
    const subject = subjectDocs[idx % subjectDocs.length];
    const destName = `main_${idx + 1}_${f.src}`;
    const size = copyTestFile('student-documents', f.src, destName);
    // eslint-disable-next-line no-await-in-loop
    await StudentDocumentItem.create({
      owner: studentMain._id,
      title: `${subject.meta.name} — ${f.src}`,
      documentRole: f.role,
      fileUrl: `/uploads/student-documents/${destName}`,
      originalName: f.src,
      mimeType: mimeFor(f.src),
      sizeBytes: size,
      uploadedAt: new Date(),
      description: `Tệp mẫu thật (${f.src}) để xem bản preview tài liệu.`,
      concept: subject.doc._id,
      processingStatus: f.status,
      status: 'active',
    });
  }

  const otherDocOwners = [svC, svD, svE];
  for (const [idx, owner] of otherDocOwners.entries()) {
    const subject = subjectDocs[(idx + 1) % subjectDocs.length];
    const f = personalDocFiles[idx % personalDocFiles.length];
    const destName = `${owner.email.split('@')[0]}_${f.src}`;
    const size = copyTestFile('student-documents', f.src, destName);
    // eslint-disable-next-line no-await-in-loop
    await StudentDocumentItem.create({
      owner: owner._id,
      title: `${subject.meta.name} — ${f.src}`,
      documentRole: f.role,
      fileUrl: `/uploads/student-documents/${destName}`,
      originalName: f.src,
      mimeType: mimeFor(f.src),
      sizeBytes: size,
      uploadedAt: new Date(),
      description: `Tệp mẫu thật (${f.src}).`,
      concept: subject.doc._id,
      processingStatus: f.status,
      status: 'active',
    });
  }

  // -----------------------------------------------------------------------------------------
  // Step 6: student-subject links — every active student follows all 5 subjects; cover
  // pinned/archived display states too.
  // -----------------------------------------------------------------------------------------
  console.log('Đang gắn môn học vào từng tài khoản học sinh...');
  const activeStudents = [studentMain, svB, svC, svD, svE, svF, svG];
  for (const student of activeStudents) {
    for (const [idx, subject] of subjectDocs.entries()) {
      // eslint-disable-next-line no-await-in-loop
      await StudentSubjectItem.create({
        owner: student._id,
        concept: subject.doc._id,
        pinned: idx === 0,
        archivedAt: null,
        displayOrder: idx,
      });
    }
  }
  // sv.locked keeps one archived subject link to demonstrate the archived state.
  await StudentSubjectItem.create({
    owner: svLocked._id,
    concept: subjectDocs[0].doc._id,
    pinned: false,
    archivedAt: dayShift(-10),
    displayOrder: 0,
  });

  // -----------------------------------------------------------------------------------------
  // Step 7: Mastery — sv.c gets full mastery coverage across levels/learningStates for subject 1
  // (Triết học) and subject 2 (Giải tích 1); studentMain/sv.b/sv.d stay with no mastery yet.
  // -----------------------------------------------------------------------------------------
  console.log('Đang tạo Mastery...');
  const masteryPlan = [
    { score: 92, level: 'mastered', learningState: 'APPLIED' },
    { score: 78, level: 'proficient', learningState: 'UNDERSTOOD' },
    { score: 55, level: 'developing', learningState: 'PRACTICING' },
    { score: 30, level: 'developing', learningState: 'DECAY_RISK' },
    { score: 10, level: 'novice', learningState: 'LEARNING' },
    { score: 0, level: 'novice', learningState: 'LEARNING' },
  ];
  const masteryConcepts = [
    ...subjectDocs[0].chapters.flatMap((c) => c.concepts),
    ...subjectDocs[1].chapters.flatMap((c) => c.concepts),
  ];
  for (const [idx, concept] of masteryConcepts.entries()) {
    const plan = masteryPlan[idx % masteryPlan.length];
    // eslint-disable-next-line no-await-in-loop
    await MasteryItem.create({
      owner: svC._id,
      concept: concept.doc._id,
      score: plan.score,
      level: plan.level,
      learningState: plan.learningState,
      attemptsCount: 3,
      correctCount: Math.round((plan.score / 100) * 3),
      lastAttemptAt: dayShift(-idx),
      history: [
        { score: plan.score, level: plan.level, reason: 'initial_grading', evidenceType: 'practice', aiLevel: 0, at: dayShift(-idx - 1) },
        { score: plan.score, level: plan.level, reason: 'content_completed', at: dayShift(-idx) },
      ],
    });
  }

  // -----------------------------------------------------------------------------------------
  // Step 7b: full dashboard data for the MAIN demo account (student@navilearn.local) — Mastery
  // across all 5 subjects + an active goal/plan per subject with a mix of done/planned sessions.
  // Without this, every stat/chart on Trang chủ and Môn học của tôi for this account (Mastery
  // trung bình, Đã nắm vững, Có nguy cơ quên, Trạng thái kiến thức, Xu hướng Mastery 7 ngày,
  // Buổi học đã hoàn thành, Tỷ lệ hoàn thành trung bình) reads as an empty/zero state.
  // -----------------------------------------------------------------------------------------
  console.log('Đang tạo dữ liệu Mastery/kế hoạch đầy đủ cho tài khoản chính...');
  const mainScorePlan = [
    [{ score: 92, state: 'APPLIED' }, { score: 78, state: 'UNDERSTOOD' }, { score: 45, state: 'PRACTICING' }],
    [{ score: 88, state: 'UNDERSTOOD' }, { score: 60, state: 'PRACTICING' }, { score: 35, state: 'LEARNING' }],
    [{ score: 95, state: 'APPLIED' }, { score: 50, state: 'PRACTICING' }, { score: 20, state: 'LEARNING' }],
    [{ score: 70, state: 'UNDERSTOOD' }, { score: 65, state: 'PRACTICING' }, { score: 40, state: 'LEARNING' }],
    [{ score: 90, state: 'APPLIED' }, { score: 58, state: 'PRACTICING' }, { score: 30, state: 'LEARNING' }],
  ];
  const levelFor = (score) => (score >= 85 ? 'mastered' : score >= 70 ? 'proficient' : score >= 40 ? 'developing' : 'novice');
  const doneDays = [-6, -4, -2];
  const plannedDays = [1, 3, 5];
  let historyDayCursor = 0;
  for (const [sIdx, subject] of subjectDocs.entries()) {
    const steps = templatesBySubject[subject.doc._id.toString()].steps;
    const sessions = steps.map((s, i) => {
      const isDone = i < 3;
      const dayOffset = isDone ? doneDays[i] : plannedDays[i - 3];
      return {
        concept: subject.doc._id,
        seq: i + 1,
        startAt: dayShift(dayOffset),
        durationMin: s.durationMin,
        status: isDone ? 'done' : 'planned',
        title: s.title,
        chapterTitle: s.chapterTitle,
        objectives: s.objectives,
        theoryContent: s.theoryContent,
        questions: s.questions,
        lessonId: s.lessonId,
        quizPassed: isDone,
      };
    });
    // eslint-disable-next-line no-await-in-loop
    const goal = await PlanningGoal.create({
      owner: studentMain._id,
      status: 'active',
      subjectId: subject.doc._id,
      concept: subject.doc._id,
      scopeKnowledgeIds: [subject.doc._id],
      examType: 'final',
      title: `Chinh phục ${subject.meta.name} — mục tiêu học tập`,
      name: `Chinh phục ${subject.meta.name} — mục tiêu học tập`,
      targetScore: 8,
      deadline: dayShift(20 + sIdx * 3),
      minutesPerDay: 60,
      restDays: [],
      importance: 4,
      activatedAt: dayShift(-7),
    });
    // eslint-disable-next-line no-await-in-loop
    await PlanningItem.create({
      owner: studentMain._id,
      title: `Lộ trình ${subject.meta.name}`,
      status: 'active',
      goal: goal._id,
      reason: 'Áp dụng từ mẫu lộ trình đã publish.',
      feasibility: 'green',
      sessions,
    });

    // Mastery for the 3 concepts behind this subject's "done" sessions above.
    const flatConcepts = subject.chapters.flatMap((c) => c.concepts);
    for (const [k, p] of mainScorePlan[sIdx].entries()) {
      const conceptDoc = flatConcepts[k].doc;
      const level = levelFor(p.score);
      const dayOffset = -(historyDayCursor % 7);
      historyDayCursor += 1;
      // eslint-disable-next-line no-await-in-loop
      await MasteryItem.create({
        owner: studentMain._id,
        concept: conceptDoc._id,
        score: p.score,
        level,
        learningState: p.state,
        attemptsCount: 3,
        correctCount: Math.round((p.score / 100) * 3),
        lastAttemptAt: dayShift(dayOffset),
        history: [
          { score: p.score, level, reason: 'initial_grading', evidenceType: 'practice', aiLevel: 0, at: dayShift(dayOffset - 1) },
          { score: p.score, level, reason: 'content_completed', at: dayShift(dayOffset) },
        ],
      });
    }
  }

  // -----------------------------------------------------------------------------------------
  // Step 8: WrongItem — a few open and a few mastered wrong answers for sv.c.
  // -----------------------------------------------------------------------------------------
  console.log('Đang tạo sổ tay câu sai (WrongItem)...');
  const sampleQuestions = Object.values(allQuestionsByConcept).flat().slice(0, 6);
  for (const [idx, q] of sampleQuestions.entries()) {
    // eslint-disable-next-line no-await-in-loop
    await WrongItem.create({
      owner: svC._id,
      question: q._id,
      concept: q.concept,
      wrongCount: idx + 1,
      lastWrongAt: dayShift(-idx),
      status: idx % 2 === 0 ? 'open' : 'mastered',
    });
  }
  const mainWrongQuestions = Object.values(allQuestionsByConcept).flat().slice(6, 12);
  for (const [idx, q] of mainWrongQuestions.entries()) {
    // eslint-disable-next-line no-await-in-loop
    await WrongItem.create({
      owner: studentMain._id,
      question: q._id,
      concept: q.concept,
      wrongCount: idx + 1,
      lastWrongAt: dayShift(-idx),
      status: idx % 3 === 0 ? 'mastered' : 'open',
    });
  }

  // -----------------------------------------------------------------------------------------
  // Step 9: PlanningGoal + PlanningItem — full spread of statuses across students.
  // -----------------------------------------------------------------------------------------
  console.log('Đang tạo mục tiêu & kế hoạch ôn thi...');
  const subjTriet = subjectDocs[0].doc;
  const subjGt1 = subjectDocs[1].doc;
  const subjGt2 = subjectDocs[2].doc;
  const subjDstt = subjectDocs[3].doc;
  const subjXstk = subjectDocs[4].doc;
  const tplTriet = templatesBySubject[subjTriet._id.toString()];
  const tplGt1 = templatesBySubject[subjGt1._id.toString()];

  function stepsOf(tpl) {
    return tpl.steps;
  }

  // sv.b: active goal, proposed plan (pending confirmation), feasibility yellow.
  const goalB = await PlanningGoal.create({
    owner: svB._id,
    status: 'active',
    subjectId: subjGt1._id,
    concept: subjGt1._id,
    scopeKnowledgeIds: [subjGt1._id],
    examType: 'midterm',
    title: 'Chinh phục 7 điểm Giải tích 1 — giữa kỳ',
    name: 'Chinh phục 7 điểm Giải tích 1 — giữa kỳ',
    targetScore: 7,
    deadline: dayShift(14),
    minutesPerDay: 45,
    restDays: [],
    importance: 4,
  });
  await PlanningItem.create({
    owner: svB._id,
    title: 'Đề xuất lộ trình Giải tích 1',
    status: 'proposed',
    goal: goalB._id,
    reason: 'Đề xuất tự động dựa trên mẫu lộ trình đã publish.',
    expiresAt: dayShift(3),
    feasibility: 'yellow',
    sessions: stepsOf(tplGt1).slice(0, 4).map((s, i) => ({
      concept: subjGt1._id,
      seq: i + 1,
      startAt: dayShift(i + 1),
      durationMin: s.durationMin,
      status: 'planned',
      title: s.title,
      chapterTitle: s.chapterTitle,
      objectives: s.objectives,
      theoryContent: s.theoryContent,
      questions: s.questions,
      lessonId: s.lessonId,
    })),
  });

  // sv.c: active goal + active plan (already in progress, some sessions done).
  const goalC = await PlanningGoal.create({
    owner: svC._id,
    status: 'active',
    subjectId: subjTriet._id,
    concept: subjTriet._id,
    scopeKnowledgeIds: [subjTriet._id],
    examType: 'final',
    title: 'Chinh phục 8 điểm Triết học Mác – Lênin — cuối kỳ',
    name: 'Chinh phục 8 điểm Triết học Mác – Lênin — cuối kỳ',
    targetScore: 8,
    deadline: dayShift(10),
    minutesPerDay: 60,
    restDays: [],
    importance: 5,
    activatedAt: dayShift(-5),
  });
  await PlanningItem.create({
    owner: svC._id,
    title: 'Lộ trình Triết học Mác – Lênin',
    status: 'active',
    goal: goalC._id,
    reason: 'Áp dụng từ mẫu lộ trình đã publish.',
    feasibility: 'green',
    sessions: stepsOf(tplTriet).map((s, i) => ({
      concept: subjTriet._id,
      seq: i + 1,
      startAt: dayShift(i - 2),
      durationMin: s.durationMin,
      status: i < 2 ? 'done' : 'planned',
      title: s.title,
      chapterTitle: s.chapterTitle,
      objectives: s.objectives,
      theoryContent: s.theoryContent,
      questions: s.questions,
      lessonId: s.lessonId,
      quizPassed: i < 2,
    })),
  });

  // sv.d: active goal with a session scheduled exactly today (dayOffset 0), nothing completed yet.
  const goalD = await PlanningGoal.create({
    owner: svD._id,
    status: 'active',
    subjectId: subjGt2._id,
    concept: subjGt2._id,
    scopeKnowledgeIds: [subjGt2._id],
    examType: 'final',
    title: 'Chinh phục 8 điểm Giải tích 2 — cuối kỳ',
    name: 'Chinh phục 8 điểm Giải tích 2 — cuối kỳ',
    targetScore: 8,
    deadline: dayShift(7),
    minutesPerDay: 60,
    restDays: [],
    importance: 4,
  });
  const gt2Steps = templatesBySubject[subjGt2._id.toString()].steps;
  await PlanningItem.create({
    owner: svD._id,
    title: 'Lộ trình Giải tích 2',
    status: 'active',
    goal: goalD._id,
    reason: 'Áp dụng từ mẫu lộ trình đã publish.',
    feasibility: 'green',
    sessions: gt2Steps.map((s, i) => ({
      concept: subjGt2._id,
      seq: i + 1,
      startAt: dayShift(i),
      durationMin: s.durationMin,
      status: 'planned',
      title: s.title,
      chapterTitle: s.chapterTitle,
      objectives: s.objectives,
      theoryContent: s.theoryContent,
      questions: s.questions,
      lessonId: s.lessonId,
    })),
  });

  // sv.e: active goal with overdue (missed) sessions in the past and a reschedule-worthy future.
  const goalE = await PlanningGoal.create({
    owner: svE._id,
    status: 'active',
    subjectId: subjDstt._id,
    concept: subjDstt._id,
    scopeKnowledgeIds: [subjDstt._id],
    examType: 'final',
    title: 'Chinh phục 8 điểm Đại số tuyến tính — cuối kỳ',
    name: 'Chinh phục 8 điểm Đại số tuyến tính — cuối kỳ',
    targetScore: 8,
    deadline: dayShift(9),
    minutesPerDay: 60,
    restDays: [],
    importance: 4,
  });
  const dsttSteps = templatesBySubject[subjDstt._id.toString()].steps;
  await PlanningItem.create({
    owner: svE._id,
    title: 'Lộ trình Đại số tuyến tính',
    status: 'active',
    goal: goalE._id,
    reason: 'Áp dụng từ mẫu lộ trình đã publish.',
    feasibility: 'red',
    sessions: dsttSteps.map((s, i) => {
      const dayOffset = i - 3; // first 3 steps already in the past
      let status = 'planned';
      if (dayOffset < -1) status = 'missed';
      else if (dayOffset === -1) status = 'done';
      return {
        concept: subjDstt._id,
        seq: i + 1,
        startAt: dayShift(dayOffset),
        durationMin: s.durationMin,
        status,
        title: s.title,
        chapterTitle: s.chapterTitle,
        objectives: s.objectives,
        theoryContent: s.theoryContent,
        questions: s.questions,
        lessonId: s.lessonId,
        quizPassed: status === 'done',
      };
    }),
  });

  // sv.f: completed goal with a closing summary.
  const goalF = await PlanningGoal.create({
    owner: svF._id,
    status: 'completed',
    subjectId: subjXstk._id,
    concept: subjXstk._id,
    scopeKnowledgeIds: [subjXstk._id],
    examType: 'midterm',
    title: 'Chinh phục 7 điểm Xác suất thống kê — giữa kỳ',
    name: 'Chinh phục 7 điểm Xác suất thống kê — giữa kỳ',
    targetScore: 7,
    examResultScore: 7.5,
    deadline: dayShift(-2),
    minutesPerDay: 45,
    restDays: [],
    importance: 3,
    activatedAt: dayShift(-20),
    closedAt: dayShift(-2),
    closingNote: 'Đạt mục tiêu, hoàn thành toàn bộ lộ trình trước hạn.',
    summary: { averageScore: 7.5, weakConcepts: [], generatedAt: dayShift(-2) },
  });
  const xstkSteps = templatesBySubject[subjXstk._id.toString()].steps;
  await PlanningItem.create({
    owner: svF._id,
    title: 'Lộ trình Xác suất thống kê (đã hoàn thành)',
    status: 'superseded',
    goal: goalF._id,
    reason: 'Lộ trình đã hoàn thành toàn bộ.',
    feasibility: 'green',
    sessions: xstkSteps.map((s, i) => ({
      concept: subjXstk._id,
      seq: i + 1,
      startAt: dayShift(i - 20),
      durationMin: s.durationMin,
      status: 'done',
      title: s.title,
      chapterTitle: s.chapterTitle,
      objectives: s.objectives,
      quizPassed: true,
    })),
  });

  // sv.g: expired goal, archived — no active plan.
  await PlanningGoal.create({
    owner: svG._id,
    status: 'expired',
    subjectId: subjGt1._id,
    concept: subjGt1._id,
    scopeKnowledgeIds: [subjGt1._id],
    examType: 'midterm',
    title: 'Chinh phục 7 điểm Giải tích 1 — giữa kỳ (đã hết hạn)',
    name: 'Chinh phục 7 điểm Giải tích 1 — giữa kỳ (đã hết hạn)',
    targetScore: 7,
    deadline: dayShift(-15),
    importance: 3,
    closedAt: dayShift(-14),
    closingNote: 'Mục tiêu hết hạn, không hoàn thành đúng tiến độ.',
  });
  await PlanningGoal.create({
    owner: svG._id,
    status: 'archived',
    subjectId: subjDstt._id,
    concept: subjDstt._id,
    scopeKnowledgeIds: [subjDstt._id],
    examType: 'other',
    title: 'Ôn tập Đại số tuyến tính (đã lưu trữ)',
    name: 'Ôn tập Đại số tuyến tính (đã lưu trữ)',
    targetScore: 6,
    deadline: dayShift(-40),
    importance: 2,
    closedAt: dayShift(-35),
  });
  // A draft goal + a paused goal, to round out every PlanningGoal.status value.
  await PlanningGoal.create({
    owner: studentMain._id,
    status: 'draft',
    wizardStep: 2,
    title: 'Mục tiêu nháp — chưa hoàn tất thiết lập',
  });
  await PlanningGoal.create({
    owner: svB._id,
    status: 'paused',
    subjectId: subjXstk._id,
    concept: subjXstk._id,
    scopeKnowledgeIds: [subjXstk._id],
    examType: 'retake',
    title: 'Ôn thi lại Xác suất thống kê (tạm dừng)',
    name: 'Ôn thi lại Xác suất thống kê (tạm dừng)',
    targetScore: 6,
    deadline: dayShift(25),
    importance: 2,
    pauseReason: 'Tạm dừng để ưu tiên môn khác trong kỳ này.',
    pausedAt: dayShift(-1),
  });

  // -----------------------------------------------------------------------------------------
  // Step 9b: top up every other test account the same way Step 7b did for the main account —
  // Mastery + an active goal/plan on every subject that account doesn't already cover, so none
  // of their dashboards read as an all-zero state either. Skips a subject's Mastery/active-plan
  // slot if Step 9 already gave that account real data there, so the hand-crafted scenarios
  // (today's session, overdue sessions, completed/expired goals, locked account) are untouched.
  // -----------------------------------------------------------------------------------------
  console.log('Đang bổ sung Mastery/kế hoạch đầy đủ cho các tài khoản test còn lại...');
  async function fillFullDashboard(student) {
    const existingActivePlans = await PlanningItem.find({ owner: student._id, status: 'active' }).select('sessions.concept');
    const coveredSubjectIds = new Set(existingActivePlans.flatMap((p) => p.sessions.map((s) => String(s.concept))));
    const existingMastery = await MasteryItem.find({ owner: student._id }).select('concept');
    const coveredConceptIds = new Set(existingMastery.map((m) => String(m.concept)));

    for (const [sIdx, subject] of subjectDocs.entries()) {
      const flatConcepts = subject.chapters.flatMap((c) => c.concepts);
      for (const [k, p] of mainScorePlan[sIdx].entries()) {
        const conceptDoc = flatConcepts[k].doc;
        if (coveredConceptIds.has(String(conceptDoc._id))) continue; // eslint-disable-line no-continue
        const level = levelFor(p.score);
        const dayOffset = -(historyDayCursor % 7);
        historyDayCursor += 1;
        // eslint-disable-next-line no-await-in-loop
        await MasteryItem.create({
          owner: student._id,
          concept: conceptDoc._id,
          score: p.score,
          level,
          learningState: p.state,
          attemptsCount: 3,
          correctCount: Math.round((p.score / 100) * 3),
          lastAttemptAt: dayShift(dayOffset),
          history: [
            { score: p.score, level, reason: 'initial_grading', evidenceType: 'practice', aiLevel: 0, at: dayShift(dayOffset - 1) },
            { score: p.score, level, reason: 'content_completed', at: dayShift(dayOffset) },
          ],
        });
      }

      if (coveredSubjectIds.has(String(subject.doc._id))) continue; // eslint-disable-line no-continue

      const steps = templatesBySubject[subject.doc._id.toString()].steps;
      const sessions = steps.map((s, i) => {
        const isDone = i < 3;
        const dayOffset = isDone ? doneDays[i] : plannedDays[i - 3];
        return {
          concept: subject.doc._id,
          seq: i + 1,
          startAt: dayShift(dayOffset),
          durationMin: s.durationMin,
          status: isDone ? 'done' : 'planned',
          title: s.title,
          chapterTitle: s.chapterTitle,
          objectives: s.objectives,
          theoryContent: s.theoryContent,
          questions: s.questions,
          lessonId: s.lessonId,
          quizPassed: isDone,
        };
      });
      // eslint-disable-next-line no-await-in-loop
      const goal = await PlanningGoal.create({
        owner: student._id,
        status: 'active',
        subjectId: subject.doc._id,
        concept: subject.doc._id,
        scopeKnowledgeIds: [subject.doc._id],
        examType: 'final',
        title: `Chinh phục ${subject.meta.name} — mục tiêu học tập`,
        name: `Chinh phục ${subject.meta.name} — mục tiêu học tập`,
        targetScore: 8,
        deadline: dayShift(20 + sIdx * 3),
        minutesPerDay: 60,
        restDays: [],
        importance: 4,
        activatedAt: dayShift(-7),
      });
      // eslint-disable-next-line no-await-in-loop
      await PlanningItem.create({
        owner: student._id,
        title: `Lộ trình ${subject.meta.name}`,
        status: 'active',
        goal: goal._id,
        reason: 'Áp dụng từ mẫu lộ trình đã publish.',
        feasibility: 'green',
        sessions,
      });
    }
  }
  for (const student of [svB, svC, svD, svE, svF, svG, svLocked]) {
    // eslint-disable-next-line no-await-in-loop
    await fillFullDashboard(student);
  }

  // -----------------------------------------------------------------------------------------
  // Step 10: Notifications — spread of categories/read states + one broadcast.
  // -----------------------------------------------------------------------------------------
  console.log('Đang tạo thông báo...');
  const notifTargets = [studentMain, svB, svC, svD, svE, svF, svG];
  for (const [idx, target] of notifTargets.entries()) {
    // eslint-disable-next-line no-await-in-loop
    await NotificationItem.create({
      owner: target._id,
      title: 'Nhắc lịch học hôm nay',
      content: 'Bạn có một buổi học trong lộ trình ôn thi hôm nay. Hãy hoàn thành đúng hạn nhé!',
      status: 'open',
      category: 'hoc_tap',
      read: idx % 2 === 0,
      link: '/student/planner',
    });
    // eslint-disable-next-line no-await-in-loop
    await NotificationItem.create({
      owner: target._id,
      title: 'Cảnh báo rủi ro tiến độ',
      content: 'Tiến độ ôn tập của bạn đang chậm hơn kế hoạch. Xem gợi ý điều chỉnh lộ trình.',
      status: 'in_progress',
      category: 'hoc_tap',
      read: false,
      link: '/student/planner',
      riskWarningKey: `adaptive-risk-${target._id.toString()}`,
    });
  }
  const broadcastId = new mongoose.Types.ObjectId();
  for (const target of notifTargets) {
    // eslint-disable-next-line no-await-in-loop
    await NotificationItem.create({
      owner: target._id,
      title: 'Thông báo hệ thống: bảo trì định kỳ',
      content: 'NaviLearn sẽ bảo trì hệ thống lúc 23:00 hôm nay, dự kiến 30 phút.',
      status: 'resolved',
      category: 'he_thong',
      read: true,
      broadcastId,
      audienceLabel: 'Toàn bộ học sinh',
    });
  }

  // -----------------------------------------------------------------------------------------
  // Step 11: "Trắc nghiệm luyện tập" — quick-practice / placement / chapter-test configs and
  // attempts for every active student, each titled with its subject/concept so the list is
  // readable (this is what the student@ screenshot's wall of identical "Câu hỏi nhanh (auto)"
  // rows was missing), covering submitted (passed/failed) and in-progress attempt states.
  // -----------------------------------------------------------------------------------------
  console.log('Đang tạo đề trắc nghiệm luyện tập (quick quiz/placement/chapter test)...');
  function questionsForConcept(conceptId) {
    return allQuestionsByConcept[conceptId.toString()] || [];
  }
  function questionsForChapter(chapterInfo) {
    return chapterInfo.concepts.flatMap((c) => questionsForConcept(c.doc._id));
  }
  function questionsForSubject(subject) {
    return subject.chapters.flatMap((ch) => questionsForChapter(ch));
  }
  function buildAnswers(questions, { allCorrect }) {
    return questions.map((q) => {
      const correctIdx = q.options.findIndex((o) => o.isCorrect);
      const selectedOptionIndex = allCorrect ? correctIdx : (correctIdx + 1) % q.options.length;
      const isCorrect = selectedOptionIndex === correctIdx;
      return { question: q._id, selectedOptionIndex, isCorrect, earnedPoints: isCorrect ? q.points : 0 };
    });
  }
  async function submitAttempt(owner, config, questions, { allCorrect, startDay }) {
    const answers = buildAnswers(questions, { allCorrect });
    const correctCount = answers.filter((a) => a.isCorrect).length;
    const score = questions.length ? Math.round((correctCount / questions.length) * 100) : 0;
    await AssessmentItem.create({
      owner: owner._id,
      assessmentConfig: config._id,
      concept: config.concept,
      answers,
      status: 'submitted',
      score,
      passed: score >= config.passScore,
      startedAt: dayShift(startDay, 18),
      submittedAt: dayShift(startDay, 19),
    });
  }

  const quizStudents = [studentMain, svB, svC, svD, svE, svF, svG];
  for (const [i, student] of quizStudents.entries()) {
    const subjectA = subjectDocs[i % subjectDocs.length];
    const subjectB = subjectDocs[(i + 1) % subjectDocs.length];
    const conceptA = subjectA.chapters[0].concepts[0];
    const chapterForTest = subjectA.chapters[1];

    // Quick practice (Câu hỏi nhanh) on one concept — submitted, scored high.
    const qA = questionsForConcept(conceptA.doc._id);
    // eslint-disable-next-line no-await-in-loop
    const configPractice = await AssessmentConfigItem.create({
      owner: student._id,
      title: `Câu hỏi nhanh — ${conceptA.meta.name} (auto)`,
      concept: conceptA.doc._id,
      questions: qA.map((q) => q._id),
      passScore: 50,
      kind: 'practice',
    });
    // eslint-disable-next-line no-await-in-loop
    await submitAttempt(student, configPractice, qA, { allCorrect: true, startDay: -2 });

    // Placement (Bài đầu vào) across a whole subject — submitted, mixed score, always "passed"
    // (passScore 0, diagnostic-only, matching startPlacementCheck's own semantics).
    const qB = questionsForSubject(subjectB).slice(0, 6);
    // eslint-disable-next-line no-await-in-loop
    const configPlacement = await AssessmentConfigItem.create({
      owner: student._id,
      title: `Bài đầu vào — ${subjectB.meta.name} (auto)`,
      concept: subjectB.doc._id,
      questions: qB.map((q) => q._id),
      passScore: 0,
      kind: 'placement',
    });
    // eslint-disable-next-line no-await-in-loop
    await submitAttempt(student, configPlacement, qB, { allCorrect: i % 2 === 0, startDay: -5 });

    // Chapter test — left in_progress so the list also shows a "Chưa nộp" state, not just
    // "Chưa làm"/submitted.
    const qC = questionsForChapter(chapterForTest);
    // eslint-disable-next-line no-await-in-loop
    const configChapterTest = await AssessmentConfigItem.create({
      owner: student._id,
      title: `Kiểm tra chương — ${chapterForTest.doc.name} (auto)`,
      concept: chapterForTest.doc._id,
      questions: qC.map((q) => q._id),
      passScore: 60,
      kind: 'chapter_test',
    });
    // eslint-disable-next-line no-await-in-loop
    await AssessmentItem.create({
      owner: student._id,
      assessmentConfig: configChapterTest._id,
      concept: chapterForTest.doc._id,
      status: 'in_progress',
      startedAt: dayShift(0, 20),
    });
  }

  console.log('\nHoàn tất seed 5 môn học đầy đủ.');
  console.log(`Mật khẩu chung cho mọi tài khoản test: ${SEED_PASSWORD}`);
  await disconnectDB();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
