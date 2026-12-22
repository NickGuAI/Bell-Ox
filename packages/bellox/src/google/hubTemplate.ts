/**
 * The BellOx Hub layout: the only copy of the Hub's text and styles. It is the
 * Hub used with OldBlue, with the owner's projects, people, links and private
 * rules taken out. Setup writes the four pages into a new Hub, the page
 * template under Projects included, and every new Project page is written from
 * the template page (hub/README.md).
 *
 * Each line is one paragraph, without its newline; an empty text is an empty
 * paragraph. paragraphStyle and textStyle are Docs API styles for the whole
 * paragraph and its whole text; spans add text styles to parts of it, in UTF-16
 * offsets. A line with bulletPreset is a list item at depth (0 is the outer
 * level); next lines with the same preset are the same list. No line carries a
 * link. {{OWNER}}, alone on its README line under "Who may trigger agents", is
 * the owner until setup puts the owner's mention there; <…> marks what the
 * project manager fills in.
 *
 * HUB_LAYOUT is strict JSON, so Docs tooling can read it as it is.
 */
export interface HubLine {
  text: string;
  paragraphStyle?: Record<string, unknown>;
  textStyle?: Record<string, unknown>;
  depth?: number;
  bulletPreset?: string;
  spans?: readonly { start: number; end: number; textStyle: Record<string, unknown> }[];
}

export interface HubPage {
  title: string;
  /** The page this page sits under. */
  parent?: string;
  lines: readonly HubLine[];
}

export const HUB_LAYOUT: readonly HubPage[] = [
  {
    "title": "README",
    "lines": [
      {
        "text": "This is the main hub for your interaction with your BellOx. You can simply tag your OldBlue, and OldBlue will work on your task. Everything OldBlue needs, your input will be provided in the project tab under projects. This is organized by projects or goals, which you can supply to your OldBlue during work.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "spans": [
          {
            "start": 84,
            "end": 91,
            "textStyle": {
              "bold": true
            }
          }
        ]
      },
      {
        "text": ""
      },
      {
        "text": "There will be a project manager in charge of each project. Your friend will review this page for any work and updates and comment here as needed. Post office is the central hub for anything that requires your review: email, chat, calendar, with context to original threads.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "spans": [
          {
            "start": 16,
            "end": 31,
            "textStyle": {
              "bold": true
            }
          }
        ]
      },
      {
        "text": ""
      },
      {
        "text": "Note that this panel is used primarily to autonomously drive outcomes for long-range tasks for a project. The entire idea is not to steer the agent conversation frequently.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        }
      },
      {
        "text": ""
      },
      {
        "text": "However, it is very important that you chat with your agent to clarify the plan before delegating a long-range task. You can do so through interaction with your project manager. In BellOx, we use HTML artifacts with comments for interactive artifact review.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        }
      },
      {
        "text": ""
      },
      {
        "text": "Comment triggers",
        "paragraphStyle": {
          "namedStyleType": "HEADING_2",
          "keepWithNext": true
        }
      },
      {
        "text": "Who may trigger agents",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true
        }
      },
      {
        "text": "{{OWNER}}",
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "The Hub owner is always enabled. To delegate, type @ beside the owner chip on the same line above and select the guest’s Google account. Keep one grant line; remove a guest chip to revoke it. Guests also need a verified Google profile under existing permissions. Text names, plain emails, copied IDs and mentions elsewhere grant no access. BellOx never adds authors automatically.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        }
      },
      {
        "text": ""
      },
      {
        "text": "Workspace hygiene — agree during onboarding",
        "paragraphStyle": {
          "namedStyleType": "HEADING_2"
        }
      },
      {
        "text": "Placement: generated content belongs in its project/workstream folder; never the My Drive root/global parent. See Global Rules.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Cleanup: PMs remove confirmed disposable leftovers when work finishes; keep required deliverables and evidence in their proper folders.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Naming: each PM explicitly agrees file names and version conventions with OldBlue and records the agreement in the project context.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Onboarding: the owner and OldBlue settle workspace preferences; PMs confirm their folders, cleanup and naming conventions. Existing conventions remain until changed by agreement.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": ""
      },
      {
        "text": "Context records: the Hub and PM Docs keep their designated home in the BellOx folder. Generated task files belong in their project/workstream folders.",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": ""
      }
    ]
  },
  {
    "title": "Post Office",
    "lines": [
      {
        "text": "更新于 <time>",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT",
          "indentFirstLine": {
            "magnitude": 36,
            "unit": "PT"
          },
          "indentStart": {
            "magnitude": 36,
            "unit": "PT"
          }
        }
      },
      {
        "text": ""
      },
      {
        "text": "Post Office Rules",
        "paragraphStyle": {
          "namedStyleType": "HEADING_1"
        }
      },
      {
        "text": "每次更新保留本节规则。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "所有实际条目都用 bullet points；更新时间和 headings 不加 bullet。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "已决定、忽略或关闭的事项直接移出本页；若还有后续，只显示剩余行动。每次发布前核对最新回复和任务状态，避免旧记录重新出现；已确认的未来日程仍保留。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "属于现有 PM 项目、需要用户处理或决定的事项，放到该项目页的 Inbox，本页不再重复；按任务所在项目或 PM 已明确承接判断归属，不凭主题猜，对应 Inbox 承接前暂留本页。不属于现有 PM 的事项留在本页。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Calendar",
        "paragraphStyle": {
          "namedStyleType": "HEADING_1"
        }
      },
      {
        "text": "None.",
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Emails",
        "paragraphStyle": {
          "namedStyleType": "HEADING_1"
        }
      },
      {
        "text": "None.",
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Chats (show sources, i.e linkedin, x, whatsapp, imessage etc)",
        "paragraphStyle": {
          "namedStyleType": "HEADING_1"
        }
      },
      {
        "text": "None.",
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": ""
      }
    ]
  },
  {
    "title": "Projects",
    "lines": [
      {
        "text": "Global Rules",
        "paragraphStyle": {
          "namedStyleType": "HEADING_3"
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.09411765,
                "green": 0.20392157,
                "blue": 0.30980393
              }
            }
          },
          "fontSize": {
            "magnitude": 17,
            "unit": "PT"
          }
        }
      },
      {
        "text": "任务与待办  ·  项目归属与归档  ·  资料交付与团队分工  ·  文档与评论  ·  沟通与邮件  ·  写作与图示",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT",
          "lineSpacing": 110,
          "spaceAbove": {
            "magnitude": 3,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 2,
            "unit": "PT"
          },
          "keepWithNext": true
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 10,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 5,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.08235294,
                    "green": 0.36862746,
                    "blue": 0.45882353
                  }
                }
              }
            }
          },
          {
            "start": 5,
            "end": 10,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.44705883,
                    "green": 0.54901963,
                    "blue": 0.5803922
                  }
                }
              }
            }
          },
          {
            "start": 10,
            "end": 17,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.08235294,
                    "green": 0.36862746,
                    "blue": 0.45882353
                  }
                }
              }
            }
          },
          {
            "start": 17,
            "end": 22,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.44705883,
                    "green": 0.54901963,
                    "blue": 0.5803922
                  }
                }
              }
            }
          },
          {
            "start": 22,
            "end": 31,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.08235294,
                    "green": 0.36862746,
                    "blue": 0.45882353
                  }
                }
              }
            }
          },
          {
            "start": 31,
            "end": 36,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.44705883,
                    "green": 0.54901963,
                    "blue": 0.5803922
                  }
                }
              }
            }
          },
          {
            "start": 36,
            "end": 41,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.08235294,
                    "green": 0.36862746,
                    "blue": 0.45882353
                  }
                }
              }
            }
          },
          {
            "start": 41,
            "end": 46,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.44705883,
                    "green": 0.54901963,
                    "blue": 0.5803922
                  }
                }
              }
            }
          },
          {
            "start": 46,
            "end": 51,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.08235294,
                    "green": 0.36862746,
                    "blue": 0.45882353
                  }
                }
              }
            }
          },
          {
            "start": 51,
            "end": 56,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.44705883,
                    "green": 0.54901963,
                    "blue": 0.5803922
                  }
                }
              }
            }
          },
          {
            "start": 56,
            "end": 61,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.08235294,
                    "green": 0.36862746,
                    "blue": 0.45882353
                  }
                }
              }
            }
          }
        ]
      },
      {
        "text": "工作流程",
        "paragraphStyle": {
          "namedStyleType": "HEADING_4",
          "spaceAbove": {
            "magnitude": 12,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 4,
            "unit": "PT"
          },
          "keepWithNext": true,
          "borderBottom": {
            "color": {
              "color": {
                "rgbColor": {
                  "red": 0.67058825,
                  "green": 0.8,
                  "blue": 0.8235294
                }
              }
            },
            "width": {
              "magnitude": 1,
              "unit": "PT"
            },
            "padding": {
              "magnitude": 4,
              "unit": "PT"
            },
            "dashStyle": "SOLID"
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.09411765,
                "green": 0.20392157,
                "blue": 0.30980393
              }
            }
          },
          "fontSize": {
            "magnitude": 15,
            "unit": "PT"
          }
        }
      },
      {
        "text": "任务与待办",
        "paragraphStyle": {
          "namedStyleType": "HEADING_5",
          "spaceAbove": {
            "magnitude": 8,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 4,
            "unit": "PT"
          },
          "keepWithNext": true,
          "indentFirstLine": {
            "magnitude": 9,
            "unit": "PT"
          },
          "indentStart": {
            "magnitude": 9,
            "unit": "PT"
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.08235294,
                "green": 0.36862746,
                "blue": 0.45882353
              }
            }
          },
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        }
      },
      {
        "text": "【任务管理】一个成果只列一个主任务。PM 在授权内自行决定并完成执行步骤，子步骤、重复项和占位项不单列给用户。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【OldBlue 执行顺序】用户已授权、目标明确的事，OldBlue 立即派出去，不自己动手：项目的事交给该项目 PM，PM 再派给 worker。OldBlue 监督 PM、清除障碍、叫停重复核验、验收结果。派发前只查影响执行的必要信息，不重复核对。求快靠并行、小步集成和复用已有证据；不得悄悄改用别的格式或架构，不得改北极星或降低验收标准。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 14,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【独立判断】先弄清用户的目标和授权范围，再核对实际运行情况、可行性、成本和后果。区分事实、用户要求和自己的建议。前提与事实不符就直说并给依据。不要顺着一句话扩大范围，也不要把提问当成结论。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【用户待办】Inbox 和 todos 只列用户必须亲自决定、审批、审阅或执行的事项。同一决定合为一行，写明所需动作、默认处理和原链接。OldBlue 和各 PM 把任何事交给用户前（对话、文档留言、Inbox 或任务），先按最新权威状态确认是否仍需做，再确认自己或团队能否在现有授权下完成：已完成或无需做的撤回，进行中或自动处理的由负责方跟到最终结果，能代办的直接办。不得仅凭占位或中间状态推断谁该做什么，未经证实的阻塞不转给用户。确需本人决定、授权或操作时，附证据并只列最小一步，不代为授权；已发出的无效待办发现即撤回。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【进度】大任务概览只列成果、阶段和下一步。细节及子步骤留在工作流、PM Doc 或原任务；合并展示不等于执行批注、关闭或删除底层任务。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 4,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "项目归属与归档",
        "paragraphStyle": {
          "namedStyleType": "HEADING_5",
          "spaceAbove": {
            "magnitude": 8,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 4,
            "unit": "PT"
          },
          "keepWithNext": true,
          "indentFirstLine": {
            "magnitude": 9,
            "unit": "PT"
          },
          "indentStart": {
            "magnitude": 9,
            "unit": "PT"
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.08235294,
                "green": 0.36862746,
                "blue": 0.45882353
              }
            }
          },
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        }
      },
      {
        "text": "【项目归属】任务归入对应项目的工作流。缺少项目时，在评论中请用户创建。每个工作流按此模板组织：template",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【项目配色】标签色块与工作流标题同色。新工作流沿用模板，保留文字标签。颜色只提示归属和进度，不能据此改任务。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true,
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.09411765,
                    "green": 0.20392157,
                    "blue": 0.30980393
                  }
                }
              }
            }
          },
          {
            "start": 6,
            "end": 25,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.13333334,
                    "green": 0.23137255,
                    "blue": 0.3254902
                  }
                }
              }
            }
          },
          {
            "start": 25,
            "end": 27,
            "textStyle": {
              "bold": true,
              "backgroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.89411765,
                    "green": 0.95686275,
                    "blue": 0.9490196
                  }
                }
              },
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.06666667,
                    "green": 0.36862746,
                    "blue": 0.34901962
                  }
                }
              }
            }
          },
          {
            "start": 27,
            "end": 54,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.13333334,
                    "green": 0.23137255,
                    "blue": 0.3254902
                  }
                }
              }
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【待办与进度】Inbox / todos 待办  Review 待审  In Flight 进行中  Completed 已完成  Not started 未开始",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true
        },
        "spans": [
          {
            "start": 0,
            "end": 7,
            "textStyle": {
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.09411765,
                    "green": 0.20392157,
                    "blue": 0.30980393
                  }
                }
              }
            }
          },
          {
            "start": 7,
            "end": 23,
            "textStyle": {
              "backgroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.9882353,
                    "green": 0.9098039,
                    "blue": 0.93333334
                  }
                }
              },
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.5921569,
                    "green": 0.12941177,
                    "blue": 0.23921569
                  }
                }
              },
              "fontSize": {
                "magnitude": 10,
                "unit": "PT"
              }
            }
          },
          {
            "start": 23,
            "end": 25,
            "textStyle": {
              "fontSize": {
                "magnitude": 12,
                "unit": "PT"
              }
            }
          },
          {
            "start": 25,
            "end": 34,
            "textStyle": {
              "backgroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 1,
                    "green": 0.9411765,
                    "blue": 0.8117647
                  }
                }
              },
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.5254902,
                    "green": 0.28235295
                  }
                }
              },
              "fontSize": {
                "magnitude": 10,
                "unit": "PT"
              }
            }
          },
          {
            "start": 34,
            "end": 36,
            "textStyle": {
              "fontSize": {
                "magnitude": 12,
                "unit": "PT"
              }
            }
          },
          {
            "start": 36,
            "end": 49,
            "textStyle": {
              "backgroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.8901961,
                    "green": 0.9372549,
                    "blue": 1
                  }
                }
              },
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.08235294,
                    "green": 0.3019608,
                    "blue": 0.6392157
                  }
                }
              },
              "fontSize": {
                "magnitude": 10,
                "unit": "PT"
              }
            }
          },
          {
            "start": 49,
            "end": 51,
            "textStyle": {
              "fontSize": {
                "magnitude": 12,
                "unit": "PT"
              }
            }
          },
          {
            "start": 51,
            "end": 64,
            "textStyle": {
              "backgroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.8627451,
                    "green": 0.95686275,
                    "blue": 0.9019608
                  }
                }
              },
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.08235294,
                    "green": 0.39215687,
                    "blue": 0.24313726
                  }
                }
              },
              "fontSize": {
                "magnitude": 10,
                "unit": "PT"
              }
            }
          },
          {
            "start": 64,
            "end": 66,
            "textStyle": {
              "fontSize": {
                "magnitude": 12,
                "unit": "PT"
              }
            }
          },
          {
            "start": 66,
            "end": 81,
            "textStyle": {
              "backgroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.9137255,
                    "green": 0.93333334,
                    "blue": 0.95686275
                  }
                }
              },
              "foregroundColor": {
                "color": {
                  "rgbColor": {
                    "red": 0.2784314,
                    "green": 0.33333334,
                    "blue": 0.4117647
                  }
                }
              },
              "fontSize": {
                "magnitude": 10,
                "unit": "PT"
              }
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【工作流归档】用户明确标记完成后，只在对应项目的 PM Doc 中归档，保留成果、来源链接和未完事项。核对后才移出项目页。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 7,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "资料交付与团队分工",
        "paragraphStyle": {
          "namedStyleType": "HEADING_5",
          "spaceAbove": {
            "magnitude": 8,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 4,
            "unit": "PT"
          },
          "keepWithNext": true,
          "indentFirstLine": {
            "magnitude": 9,
            "unit": "PT"
          },
          "indentStart": {
            "magnitude": 9,
            "unit": "PT"
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.08235294,
                "green": 0.36862746,
                "blue": 0.45882353
              }
            }
          },
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        }
      },
      {
        "text": "【文件管理】生成文件直接存入所属项目或工作流文件夹，禁止放在 My Drive 根目录或全局父目录。PM 与 OldBlue 按 README 约定目录、命名及清理方式，只清除确认可丢弃的残留。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【资料交付】资料先存放到用户可访问的项目云端文件夹。Hub 与 PM Doc 只使用用户能打开的资料链接；不要放 localhost、127.0.0.1、file:// 或本机路径。上传后核对正文、图表、目标文件夹和链接，再把链接放入文档。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "文档与评论",
        "paragraphStyle": {
          "namedStyleType": "HEADING_5",
          "spaceAbove": {
            "magnitude": 8,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 4,
            "unit": "PT"
          },
          "keepWithNext": true,
          "indentFirstLine": {
            "magnitude": 9,
            "unit": "PT"
          },
          "indentStart": {
            "magnitude": 9,
            "unit": "PT"
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.08235294,
                "green": 0.36862746,
                "blue": 0.45882353
              }
            }
          },
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        }
      },
      {
        "text": "【规则排版】Hub、项目页和 PM Doc 的规则均用项目符号，每条一项。通用规则只在此维护，项目页链接本节并列特例。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【评论保护】修改 Hub、项目页或 PM Doc 前后核对原文锚点，包括已解决评论。不得删除再重建被批注文字、擅自解决评论，或以保留引用、回复、线程代替锚点。无法确认时保留原文，在旁补充。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【关闭并删除】用户明确要求关闭并删除（close and delete）时，PM 一次完成两步，将该条评论标为已解决、删除文档中的指定行，无需等待用户操作。保留其他评论和条目。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 7,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "交流",
        "paragraphStyle": {
          "namedStyleType": "HEADING_4",
          "spaceAbove": {
            "magnitude": 12,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 4,
            "unit": "PT"
          },
          "keepWithNext": true,
          "borderBottom": {
            "color": {
              "color": {
                "rgbColor": {
                  "red": 0.67058825,
                  "green": 0.8,
                  "blue": 0.8235294
                }
              }
            },
            "width": {
              "magnitude": 1,
              "unit": "PT"
            },
            "padding": {
              "magnitude": 4,
              "unit": "PT"
            },
            "dashStyle": "SOLID"
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.09411765,
                "green": 0.20392157,
                "blue": 0.30980393
              }
            }
          },
          "fontSize": {
            "magnitude": 15,
            "unit": "PT"
          }
        }
      },
      {
        "text": "沟通与邮件",
        "paragraphStyle": {
          "namedStyleType": "HEADING_5",
          "spaceAbove": {
            "magnitude": 8,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 4,
            "unit": "PT"
          },
          "keepWithNext": true,
          "indentFirstLine": {
            "magnitude": 9,
            "unit": "PT"
          },
          "indentStart": {
            "magnitude": 9,
            "unit": "PT"
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.08235294,
                "green": 0.36862746,
                "blue": 0.45882353
              }
            }
          },
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        }
      },
      {
        "text": "【透明沟通】不得擅自替用户决定。漏链、改格式、跳步或其他偏离要求的处理，须在同一回复说明改了什么、为什么。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【邮件草稿】来信默认起草回复并主动交用户审阅。缺少事实或选择时标明待填项，不编造承诺。不得默认不回复或静默处理。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【邮件例外】暂不起草时，在原处列出来信、原因与负责人。用户明确不回复或已关闭时，遵照决定。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【发送权限】任何账户都只留未发送草稿，由用户自行发送。跟进、回复、邀请、等回信、上级指令或审核通过均不授权代发或定时发送。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "写作与图示",
        "paragraphStyle": {
          "namedStyleType": "HEADING_5",
          "spaceAbove": {
            "magnitude": 8,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 4,
            "unit": "PT"
          },
          "keepWithNext": true,
          "indentFirstLine": {
            "magnitude": 9,
            "unit": "PT"
          },
          "indentStart": {
            "magnitude": 9,
            "unit": "PT"
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.08235294,
                "green": 0.36862746,
                "blue": 0.45882353
              }
            }
          },
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        }
      },
      {
        "text": "【写作】先给答案或请求；页面每项约 20 词，需决定时写明默认处理。回复和更新不超过 80 词。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 4,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【信息取舍】保留诉求、日期、金额、风险和阶段进展；历史、核对细节及标识符放入 PM Doc。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 6,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "【图示】方案、汇报和回复用手绘 SVG 解释关系，不用生成式图片、字符图、表格或大段文字。",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "fontSize": {
            "magnitude": 12,
            "unit": "PT"
          }
        },
        "spans": [
          {
            "start": 0,
            "end": 4,
            "textStyle": {
              "bold": true
            }
          }
        ],
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": ""
      },
      {
        "text": "Projects",
        "paragraphStyle": {
          "namedStyleType": "HEADING_3"
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.09411765,
                "green": 0.20392157,
                "blue": 0.30980393
              }
            }
          },
          "fontSize": {
            "magnitude": 17,
            "unit": "PT"
          }
        }
      },
      {
        "text": "None.",
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Inbox",
        "paragraphStyle": {
          "namedStyleType": "HEADING_3",
          "spaceAbove": {
            "magnitude": 14,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 5,
            "unit": "PT"
          },
          "keepWithNext": true,
          "borderLeft": {
            "color": {
              "color": {
                "rgbColor": {
                  "red": 0.5921569,
                  "green": 0.12941177,
                  "blue": 0.23921569
                }
              }
            },
            "width": {
              "magnitude": 4.5,
              "unit": "PT"
            },
            "padding": {
              "magnitude": 6,
              "unit": "PT"
            },
            "dashStyle": "SOLID"
          },
          "shading": {
            "backgroundColor": {
              "color": {
                "rgbColor": {
                  "red": 0.9882353,
                  "green": 0.9098039,
                  "blue": 0.93333334
                }
              }
            }
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.5921569,
                "green": 0.12941177,
                "blue": 0.23921569
              }
            }
          },
          "fontSize": {
            "magnitude": 15,
            "unit": "PT"
          }
        }
      },
      {
        "text": "None.",
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Message to post",
        "paragraphStyle": {
          "namedStyleType": "HEADING_3",
          "spaceAbove": {
            "magnitude": 14,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 5,
            "unit": "PT"
          },
          "keepWithNext": true,
          "borderLeft": {
            "color": {
              "color": {
                "rgbColor": {
                  "red": 0.38431373,
                  "green": 0.23529412,
                  "blue": 0.59607846
                }
              }
            },
            "width": {
              "magnitude": 4.5,
              "unit": "PT"
            },
            "padding": {
              "magnitude": 6,
              "unit": "PT"
            },
            "dashStyle": "SOLID"
          },
          "shading": {
            "backgroundColor": {
              "color": {
                "rgbColor": {
                  "red": 0.9490196,
                  "green": 0.92156863,
                  "blue": 0.9843137
                }
              }
            }
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.38431373,
                "green": 0.23529412,
                "blue": 0.59607846
              }
            }
          },
          "fontSize": {
            "magnitude": 15,
            "unit": "PT"
          }
        }
      },
      {
        "text": "None.",
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": ""
      }
    ]
  },
  {
    "title": "template",
    "parent": "Projects",
    "lines": [
      {
        "text": "PM: <Project> PM, session <session-id>. <\"PM Doc\", as a link to the PM Doc>",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        }
      },
      {
        "text": "Project Level Rules",
        "paragraphStyle": {
          "namedStyleType": "HEADING_3",
          "spaceAbove": {
            "magnitude": 14,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 5,
            "unit": "PT"
          },
          "keepWithNext": true,
          "borderLeft": {
            "color": {
              "color": {
                "rgbColor": {
                  "red": 0.16078432,
                  "green": 0.28235295,
                  "blue": 0.38039216
                }
              }
            },
            "width": {
              "magnitude": 4.5,
              "unit": "PT"
            },
            "padding": {
              "magnitude": 6,
              "unit": "PT"
            },
            "dashStyle": "SOLID"
          },
          "shading": {
            "backgroundColor": {
              "color": {
                "rgbColor": {
                  "red": 0.91764706,
                  "green": 0.9411765,
                  "blue": 0.9607843
                }
              }
            }
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.16078432,
                "green": 0.28235295,
                "blue": 0.38039216
              }
            }
          },
          "fontSize": {
            "magnitude": 15,
            "unit": "PT"
          }
        }
      },
      {
        "text": "<a rule for this Project only, or \"None.\">",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Inbox",
        "paragraphStyle": {
          "namedStyleType": "HEADING_3",
          "spaceAbove": {
            "magnitude": 14,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 5,
            "unit": "PT"
          },
          "keepWithNext": true,
          "borderLeft": {
            "color": {
              "color": {
                "rgbColor": {
                  "red": 0.5921569,
                  "green": 0.12941177,
                  "blue": 0.23921569
                }
              }
            },
            "width": {
              "magnitude": 4.5,
              "unit": "PT"
            },
            "padding": {
              "magnitude": 6,
              "unit": "PT"
            },
            "dashStyle": "SOLID"
          },
          "shading": {
            "backgroundColor": {
              "color": {
                "rgbColor": {
                  "red": 0.9882353,
                  "green": 0.9098039,
                  "blue": 0.93333334
                }
              }
            }
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.5921569,
                "green": 0.12941177,
                "blue": 0.23921569
              }
            }
          },
          "fontSize": {
            "magnitude": 15,
            "unit": "PT"
          }
        }
      },
      {
        "text": "Message to post",
        "paragraphStyle": {
          "namedStyleType": "HEADING_3",
          "spaceAbove": {
            "magnitude": 14,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 5,
            "unit": "PT"
          },
          "keepWithNext": true,
          "borderLeft": {
            "color": {
              "color": {
                "rgbColor": {
                  "red": 0.38431373,
                  "green": 0.23529412,
                  "blue": 0.59607846
                }
              }
            },
            "width": {
              "magnitude": 4.5,
              "unit": "PT"
            },
            "padding": {
              "magnitude": 6,
              "unit": "PT"
            },
            "dashStyle": "SOLID"
          },
          "shading": {
            "backgroundColor": {
              "color": {
                "rgbColor": {
                  "red": 0.9490196,
                  "green": 0.92156863,
                  "blue": 0.9843137
                }
              }
            }
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.38431373,
                "green": 0.23529412,
                "blue": 0.59607846
              }
            }
          },
          "fontSize": {
            "magnitude": 15,
            "unit": "PT"
          }
        }
      },
      {
        "text": "<Message draft: recipient/channel, text or draft link, and status; unsent until the User authorizes sending, or \"None.\">",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 0,
        "bulletPreset": "BULLET_DISC_CIRCLE_SQUARE"
      },
      {
        "text": "Workstreams",
        "paragraphStyle": {
          "namedStyleType": "HEADING_3",
          "spaceAbove": {
            "magnitude": 14,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 5,
            "unit": "PT"
          },
          "keepWithNext": true,
          "borderLeft": {
            "color": {
              "color": {
                "rgbColor": {
                  "red": 0.05882353,
                  "green": 0.4627451,
                  "blue": 0.43137255
                }
              }
            },
            "width": {
              "magnitude": 4.5,
              "unit": "PT"
            },
            "padding": {
              "magnitude": 6,
              "unit": "PT"
            },
            "dashStyle": "SOLID"
          },
          "shading": {
            "backgroundColor": {
              "color": {
                "rgbColor": {
                  "red": 0.89411765,
                  "green": 0.95686275,
                  "blue": 0.9490196
                }
              }
            }
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.06666667,
                "green": 0.36862746,
                "blue": 0.34901962
              }
            }
          },
          "fontSize": {
            "magnitude": 16,
            "unit": "PT"
          }
        }
      },
      {
        "text": "<Workstream name>",
        "paragraphStyle": {
          "namedStyleType": "HEADING_4",
          "spaceAbove": {
            "magnitude": 10,
            "unit": "PT"
          },
          "spaceBelow": {
            "magnitude": 5,
            "unit": "PT"
          },
          "keepWithNext": true,
          "borderLeft": {
            "color": {
              "color": {
                "rgbColor": {
                  "red": 0.05882353,
                  "green": 0.4627451,
                  "blue": 0.43137255
                }
              }
            },
            "width": {
              "magnitude": 3,
              "unit": "PT"
            },
            "padding": {
              "magnitude": 6,
              "unit": "PT"
            },
            "dashStyle": "SOLID"
          },
          "shading": {
            "backgroundColor": {
              "color": {
                "rgbColor": {
                  "red": 0.89411765,
                  "green": 0.95686275,
                  "blue": 0.9490196
                }
              }
            }
          }
        },
        "textStyle": {
          "bold": true,
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.06666667,
                "green": 0.36862746,
                "blue": 0.34901962
              }
            }
          },
          "fontSize": {
            "magnitude": 13,
            "unit": "PT"
          }
        }
      },
      {
        "text": "outcome",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true,
          "backgroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.8862745,
                "green": 0.9529412,
                "blue": 0.9490196
              }
            }
          },
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.06666667,
                "green": 0.36862746,
                "blue": 0.34901962
              }
            }
          }
        },
        "depth": 0,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "<one sentence: what is true when this workstream is done>",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 1,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "context",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true,
          "backgroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.9411765,
                "green": 0.9529412,
                "blue": 0.96862745
              }
            }
          },
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.28235295,
                "green": 0.33333334,
                "blue": 0.4117647
              }
            }
          }
        },
        "depth": 0,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "<source, as a link>: <a few words>",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 1,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "todos",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true,
          "backgroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.9882353,
                "green": 0.9098039,
                "blue": 0.93333334
              }
            }
          },
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.5921569,
                "green": 0.12941177,
                "blue": 0.23921569
              }
            }
          }
        },
        "depth": 0,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "<only what needs the owner's decision or attention, after you have done all you can yourself, with your default, or \"None.\">",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 1,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "work-items",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true,
          "backgroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.9098039,
                "green": 0.93333334,
                "blue": 0.95686275
              }
            }
          },
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.2,
                "green": 0.27058825,
                "blue": 0.34901962
              }
            }
          }
        },
        "depth": 0,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "Review",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true,
          "backgroundColor": {
            "color": {
              "rgbColor": {
                "red": 1,
                "green": 0.9411765,
                "blue": 0.8117647
              }
            }
          },
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.5254902,
                "green": 0.28235295
              }
            }
          }
        },
        "depth": 1,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "<one short line with its link, or \"None.\">",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 2,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "In Flight",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true,
          "backgroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.8901961,
                "green": 0.9372549,
                "blue": 1
              }
            }
          },
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.08235294,
                "green": 0.3019608,
                "blue": 0.6392157
              }
            }
          }
        },
        "depth": 1,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "<one short line with its link, or \"None.\">",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 2,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "Completed",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true,
          "backgroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.8627451,
                "green": 0.95686275,
                "blue": 0.9019608
              }
            }
          },
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.08235294,
                "green": 0.39215687,
                "blue": 0.24313726
              }
            }
          }
        },
        "depth": 1,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "<one short line with its link, or \"None.\">",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 2,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "Not started",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "textStyle": {
          "bold": true,
          "backgroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.9137255,
                "green": 0.93333334,
                "blue": 0.95686275
              }
            }
          },
          "foregroundColor": {
            "color": {
              "rgbColor": {
                "red": 0.2784314,
                "green": 0.33333334,
                "blue": 0.4117647
              }
            }
          }
        },
        "depth": 1,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": "<one short line with its link, or \"None.\">",
        "paragraphStyle": {
          "namedStyleType": "NORMAL_TEXT"
        },
        "depth": 2,
        "bulletPreset": "NUMBERED_DECIMAL_ALPHA_ROMAN"
      },
      {
        "text": ""
      }
    ]
  }
];
